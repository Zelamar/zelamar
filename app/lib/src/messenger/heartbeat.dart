import 'dart:async';
import 'dart:io';

/// Reads [socket] until it closes, or until it stops answering.
///
/// A connection can die without a word: a computer goes to sleep, a phone
/// moves to another network. The app would then wait for messages that
/// never come. So every [every] the socket sends a WebSocket ping, which
/// the service answers by itself, for free and without waking anything
/// (`protocol/delivery.md`). A ping left unanswered for another [every]
/// closes the connection, and the caller makes a new one.
///
/// Each binary frame goes to [onData], in order.
Future<void> readWhileAlive(
  WebSocket socket, {
  required Duration every,
  required void Function(List<int> data) onData,
}) async {
  final ended = Completer<void>();
  void end() {
    if (!ended.isCompleted) {
      ended.complete();
    }
  }

  socket.pingInterval = every;
  final subscription = socket.listen(
    (data) {
      if (data is List<int>) {
        onData(data);
      }
    },
    onError: (Object _) => end(),
    onDone: end,
    cancelOnError: true,
  );
  try {
    await ended.future;
  } finally {
    await subscription.cancel();
    unawaited(socket.close().catchError((_) {}));
  }
}
