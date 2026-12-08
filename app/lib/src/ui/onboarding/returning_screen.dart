import 'package:flutter/material.dart';
import 'package:zelamar/src/design/theme.dart';
import 'package:zelamar/src/design/tokens.dart';
import 'package:zelamar/src/messenger/messenger.dart';
import 'package:zelamar/src/ui/onboarding/account_screen.dart';
import 'package:zelamar/src/ui/onboarding/join_screen.dart';
import 'package:zelamar/src/ui/onboarding/recover_screen.dart';

/// Someone who already uses Zelamar brings their account here: from a
/// device that has it, or with the recovery key. Neither path asks for
/// anything they could not have; a newcomer who tapped here by mistake
/// finds the way to a new account.
class ReturningScreen extends StatelessWidget {
  const new({required this.messenger, super.key});

  final Messenger messenger;

  void _open(BuildContext context, Widget screen) {
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => screen));
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final text = context.text;
    return Scaffold(
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        surfaceTintColor: Colors.transparent,
      ),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: ZSpace.gutter),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Welcome back',
                    style: text.displayMedium?.copyWith(fontSize: 36),
                  ),
                  const SizedBox(height: ZSpace.sm),
                  Text(
                    'Bring your account to this device.',
                    style: text.bodyMedium,
                  ),
                  const SizedBox(height: ZSpace.xxl),
                  _Choice(
                    key: const Key('returning.device'),
                    icon: Icons.devices_outlined,
                    title: 'From my other device',
                    detail:
                        'Your phone or computer with Zelamar shows a code '
                        'to type here.',
                    onTap: () =>
                        _open(context, JoinScreen(messenger: messenger)),
                  ),
                  const SizedBox(height: ZSpace.md),
                  _Choice(
                    key: const Key('returning.recover'),
                    icon: Icons.key_outlined,
                    title: 'With my recovery key',
                    detail:
                        'The 25 letters and digits you saved when you '
                        'created your account.',
                    onTap: () =>
                        _open(context, RecoverScreen(messenger: messenger)),
                  ),
                  const SizedBox(height: ZSpace.xxl),
                  Text(
                    'Without either, the account cannot be brought back: '
                    'no one else holds its keys.',
                    style: text.bodySmall?.copyWith(color: colors.textTertiary),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: ZSpace.md),
                  TextButton(
                    key: const Key('returning.create'),
                    onPressed: () =>
                        _open(context, AccountScreen(messenger: messenger)),
                    child: const Text('New to Zelamar? Create your account'),
                  ),
                  const SizedBox(height: ZSpace.xl),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// One way back: what it needs, in a sentence.
class _Choice extends StatelessWidget {
  const new({
    required super.key,
    required this.icon,
    required this.title,
    required this.detail,
    required this.onTap,
  });

  final IconData icon;
  final String title;
  final String detail;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final text = context.text;
    return Material(
      color: colors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(ZRadius.field),
        side: BorderSide(color: colors.hairline),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(ZSpace.lg),
          child: Row(
            children: [
              Icon(icon, color: colors.accent),
              const SizedBox(width: ZSpace.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: text.titleSmall),
                    const SizedBox(height: ZSpace.xxs),
                    Text(detail, style: text.bodySmall),
                  ],
                ),
              ),
              const SizedBox(width: ZSpace.sm),
              Icon(Icons.chevron_right, color: colors.textTertiary),
            ],
          ),
        ),
      ),
    );
  }
}
