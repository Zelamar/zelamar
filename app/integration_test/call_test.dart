import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:zelamar/src/calls/call_state.dart';
import 'package:zelamar/src/messenger/key_vault.dart';
import 'package:zelamar/src/messenger/live_messenger.dart';
import 'package:zelamar/src/messenger/messenger.dart';
import 'package:zelamar/src/messenger/notifier.dart';
import 'package:zelamar/src/messenger/transport.dart';
import 'package:zelamar/src/rust/api/session.dart';
import 'package:zelamar/src/rust/frb_generated.dart';

/// A real call (ADR-0019): two app instances, each with its own Rust core
/// and WebRTC connection, call each other through a running delivery
/// service. The offer and answer travel through the encrypted chat; the
/// media goes straight from one to the other.
///
/// Needs a service:
///
///     cd server && npx wrangler dev --port 8787
///     flutter test integration_test/call_test.dart -d windows \
///       --dart-define=ZELAMAR_SERVICE=http://127.0.0.1:8787
///
/// Skipped when no service is given. With the service's stats key
/// (`--dart-define=ZELAMAR_STATS_KEY=...`), it also checks what the
/// totals counted (ADR-0023).
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(RustLib.init);

  const service = String.fromEnvironment('ZELAMAR_SERVICE');
  const statsKey = String.fromEnvironment('ZELAMAR_STATS_KEY');
  final run = Random().nextInt(1 << 30).toRadixString(36);

  /// How often each person's connection to the service dropped once made.
  final drops = <LiveMessenger, int>{};

  Future<LiveMessenger> person(String name, {Notifier? notifier}) async {
    final directory = await Directory.systemTemp.createTemp('zl-call-$name-');
    addTearDown(() async {
      for (var attempt = 0; ; attempt++) {
        try {
          await directory.delete(recursive: true);
          return;
        } on FileSystemException {
          if (attempt == 50) rethrow;
          await Future<void>.delayed(const Duration(milliseconds: 100));
        }
      }
    });
    final messenger = LiveMessenger(
      directory: directory.path,
      vault: KeyVault(directory.path, profile: 'call-$name-$run'),
      transport: ServiceTransport(Uri.parse(service)),
      notifier: notifier ?? const SilentNotifier(),
      // Often, so an unanswered ping would show within the test.
      heartbeat: const Duration(seconds: 2),
    );
    var online = false;
    messenger.addListener(() {
      if (messenger.link == Link.online) {
        online = true;
      } else if (online) {
        online = false;
        drops[messenger] = (drops[messenger] ?? 0) + 1;
      }
    });
    addTearDown(messenger.dispose);
    await messenger.start();
    return messenger;
  }

  Future<void> until(
    bool Function() condition,
    String what, {
    Duration within = const Duration(seconds: 30),
  }) async {
    final deadline = DateTime.now().add(within);
    while (!condition()) {
      if (DateTime.now().isAfter(deadline)) {
        fail('Timed out waiting until $what');
      }
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
  }

  /// Today's totals on the service, or `null` without its key.
  Future<Map<String, Object?>?> today() async {
    if (statsKey.isEmpty) {
      return null;
    }
    final client = HttpClient();
    try {
      final request = await client.getUrl(Uri.parse('$service/v0/stats'));
      request.headers.set('authorization', 'Bearer $statsKey');
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      expect(response.statusCode, 200, reason: body);
      final days = (jsonDecode(body) as Map<String, Object?>)['days']! as List;
      return days.last as Map<String, Object?>;
    } finally {
      client.close();
    }
  }

  Future<CallView?> lastCall(LiveMessenger messenger, String chat) async =>
      (await messenger.messages(chat, limit: 1)).firstOrNull?.call;

  test(
    'two people call each other: it rings, they talk, one hangs up',
    () async {
      final before = await today();
      final alice = await person('alice');
      // Bob's Zelamar is out of sight: the platform rings for him.
      final bobsPhone = _BackgroundNotifier();
      final bob = await person('bob', notifier: bobsPhone);
      final bobName = 'qc_${run}_b';
      await alice.createAccount(username: 'qc_${run}_a');
      await bob.createAccount(username: bobName);
      await until(
        () => alice.link == Link.online && bob.link == Link.online,
        'both are online',
      );
      final chat = await alice.startChat(bobName);
      await alice.sendText(chat, 'Can I call you?');
      await until(
        () =>
            bob.chats.isNotEmpty &&
            bob.chats.single.last?.text == 'Can I call you?',
        'Bob gets the message',
      );
      // Calls ring only in chats the user has accepted.
      await bob.sendText(chat, 'Sure!');
      await bob.markRead(chat);
      await until(
        () => alice.chats.single.last?.text == 'Sure!',
        'Alice gets the answer',
      );

      await alice.startCall(chat);
      await until(
        () => bob.call?.phase == CallPhase.incoming,
        'it rings on Bob’s side',
      );
      expect(bob.call?.outgoing, isFalse);
      await until(() => bobsPhone.said.isNotEmpty, 'Bob’s phone rings');
      expect(bobsPhone.said.first, 'ring @qc_${run}_a');
      await until(
        () => alice.call?.phase == CallPhase.ringing,
        'Alice hears it ring',
      );

      await bob.acceptCall();
      await until(
        () =>
            alice.call?.phase == CallPhase.active &&
            bob.call?.phase == CallPhase.active,
        'the two devices connect',
      );

      expect(bobsPhone.said, [
        'ring @qc_${run}_a',
        'stop ringing',
        'call on: @qc_${run}_a',
      ]);
      await Future<void>.delayed(const Duration(seconds: 2));
      await alice.hangUp();
      expect(alice.call?.note, CallEndNote.ended);
      await until(
        () => bob.call == null || bob.call?.phase == CallPhase.ended,
        'Bob’s call ends too',
      );
      await until(() => alice.call == null && bob.call == null, 'both close');
      expect(bobsPhone.said.last, 'call off');

      for (final messenger in [alice, bob]) {
        await until(
          () =>
              messenger.chats.single.last?.call?.outcome == CallOutcome.talked,
          'the chat shows the call',
        );
        final call = await lastCall(messenger, chat);
        expect(call?.durationMs, greaterThan(1500));
      }
      expect(bob.chats.single.unread, 0, reason: 'a call picked up is no news');

      // A video call: the camera if there is one, the call either way.
      await alice.startCall(chat, video: true);
      await until(
        () => bob.call?.phase == CallPhase.incoming && bob.call!.video,
        'a video call rings',
      );
      await bob.acceptCall();
      await until(
        () =>
            alice.call?.phase == CallPhase.active &&
            bob.call?.phase == CallPhase.active,
        'the video call connects',
      );
      await bob.hangUp();
      await until(
        () => alice.call == null && bob.call == null,
        'the video call ends',
      );
      await until(
        () => alice.chats.single.last?.call?.video ?? false,
        'the chat shows a video call',
      );

      // A call turned down.
      await alice.startCall(chat);
      await until(
        () => bob.call?.phase == CallPhase.incoming,
        'it rings again',
      );
      await bob.declineCall();
      await until(
        () => alice.call?.note == CallEndNote.declined,
        'Alice hears that Bob declined',
      );
      await until(() => alice.call == null, 'the screen closes');
      await until(
        () => alice.chats.single.last?.call?.outcome == CallOutcome.declined,
        'the chat says so',
      );

      // The service answered every ping by itself: no connection dropped.
      expect(drops[alice] ?? 0, 0, reason: 'Alice stayed connected');
      expect(drops[bob] ?? 0, 0, reason: 'Bob stayed connected');

      // The totals counted two people, each once, and three calls; never who.
      final after = await today();
      if (before != null && after != null) {
        int more(String key, [String? within]) {
          int of(Map<String, Object?> day) {
            final value = within == null
                ? day[key]
                : (day[within]! as Map<String, Object?>)[key];
            return (value as num?)?.toInt() ?? 0;
          }

          return of(after) - of(before);
        }

        expect(more('active'), 2, reason: 'Alice on screen, Bob writing');
        expect(more(Platform.operatingSystem, 'platforms'), 2);
        expect(more('calls'), 3, reason: 'a call, a video call, one declined');
        expect(more('sends'), greaterThan(2));
        expect(more('signups'), 2);
      }
    },
    skip: service.isEmpty ? 'needs a service' : null,
    timeout: const Timeout(Duration(minutes: 3)),
  );
}

/// A phone whose Zelamar is out of sight: it records what the app asks of
/// the platform instead of ringing.
class _BackgroundNotifier extends SilentNotifier {
  new();

  final said = <String>[];

  @override
  Future<bool> inFront() async => false;

  @override
  Future<void> ring({required String title, required bool video}) async =>
      said.add('ring $title');

  @override
  Future<void> stopRinging() async => said.add('stop ringing');

  @override
  Future<void> callOngoing({
    required bool on,
    String title = '',
    bool video = false,
  }) async => said.add(on ? 'call on: $title' : 'call off');
}
