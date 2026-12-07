import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:zelamar/src/messenger/heartbeat.dart';

void main() {
  const every = Duration(milliseconds: 250);

  /// A mailbox on this machine, reached through a [_Line] that can go
  /// dead: the app's end of the connection, the line, and the mailbox.
  Future<(WebSocket, _Line, Future<WebSocket>)> connect() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final accepted = Completer<WebSocket>();
    server.listen((request) async {
      final socket = await WebSocketTransformer.upgrade(request);
      socket.listen((_) {}, onError: (_) {});
      accepted.complete(socket);
    });
    final line = await _Line.to(server.port);
    addTearDown(line.cut);
    final client = await WebSocket.connect('ws://127.0.0.1:${line.port}');
    return (client, line, accepted.future);
  }

  test('a mailbox that answers keeps the connection, envelopes go through, '
      'and its close ends the reading', () async {
    final (client, _, accepted) = await connect();
    final received = <List<int>>[];
    var ended = false;
    final reading = readWhileAlive(
      client,
      every: every,
      onData: received.add,
    ).whenComplete(() => ended = true);

    final mailbox = await accepted;
    mailbox.add([1, 2, 3]);
    await Future<void>.delayed(every * 6);
    expect(ended, isFalse, reason: 'quiet but answering is alive');
    expect(received, [
      [1, 2, 3],
    ]);

    await mailbox.close();
    await reading.timeout(const Duration(seconds: 5));
  });

  test('a line that went dead is dropped, though nothing said it '
      'ended', () async {
    final (client, line, accepted) = await connect();
    await accepted;
    final started = DateTime.now();
    line.dead = true;
    await readWhileAlive(
      client,
      every: every,
      onData: (_) {},
    ).timeout(const Duration(seconds: 5));
    expect(DateTime.now().difference(started), greaterThan(every));
  });
}

/// A TCP line between the app and the mailbox that, once [dead], carries
/// nothing either way and closes nothing: a computer asleep, a phone gone
/// to another network.
class _Line {
  new _(this._server, int target) {
    _server.listen((near) async {
      final far = await Socket.connect(InternetAddress.loopbackIPv4, target);
      _sockets.addAll([near, far]);
      near.listen(
        (data) => dead ? null : far.add(data),
        onDone: () => dead ? null : far.destroy(),
        onError: (_) {},
      );
      far.listen(
        (data) => dead ? null : near.add(data),
        onDone: () => dead ? null : near.destroy(),
        onError: (_) {},
      );
    });
  }

  static Future<_Line> to(int target) async =>
      _Line._(await ServerSocket.bind(InternetAddress.loopbackIPv4, 0), target);

  final ServerSocket _server;
  final _sockets = <Socket>[];
  bool dead = false;

  int get port => _server.port;

  Future<void> cut() async {
    for (final socket in _sockets) {
      socket.destroy();
    }
    await _server.close();
  }
}
