import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:worktree_desk/desk_api.dart';
import 'package:worktree_desk/git_setup.dart';

const missing = GitStatus(available: false, message: '还没有检测到可用的 Git。');
const installed = GitStatus(
  available: true,
  path: '/Library/Developer/CommandLineTools/usr/bin/git',
  version: '2.50.1',
);

class FakeGitSetup extends GitSetup {
  GitStatus status = missing;
  int checks = 0;
  int installations = 0;
  Object? checkError;
  Completer<GitStatus>? pendingCheck;
  Completer<GitInstallResult>? pendingInstall;
  GitInstallResult result = const GitInstallResult(
    requested: true,
    message: '系统安装窗口已打开。',
  );

  @override
  Future<GitStatus> check() async {
    checks++;
    if (checkError != null) throw checkError!;
    return pendingCheck == null ? status : pendingCheck!.future;
  }

  @override
  Future<GitInstallResult> install() async {
    installations++;
    return pendingInstall == null ? result : pendingInstall!.future;
  }
}

Future<void> showGate(
  WidgetTester tester,
  FakeGitSetup setup, {
  Widget Function(String)? builder,
}) async {
  tester.view.physicalSize = const Size(1000, 650);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    MaterialApp(
      home: GitSetupGate(
        setup: setup,
        builder: builder ?? (path) => Text('工作空间 $path'),
      ),
    ),
  );
  await tester.pump();
}

Future<Object?> quit(WidgetTester tester) async {
  Object? response;
  const codec = StandardMethodCodec();
  await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
    'worktree_desk/native',
    codec.encodeMethodCall(const MethodCall('quitRequested')),
    (data) => response = codec.decodeEnvelope(data!),
  );
  return response;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('Existing Git enters the desk using the verified binary', (
    tester,
  ) async {
    final setup = FakeGitSetup()..status = installed;
    String? selected;
    await showGate(
      tester,
      setup,
      builder: (path) {
        selected = path;
        return const Text('已进入工作空间');
      },
    );
    expect(selected, installed.path);
    expect(find.text('已进入工作空间'), findsOneWidget);
    expect(setup.installations, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'Missing Git gates the backend and never installs automatically',
    (tester) async {
      final setup = FakeGitSetup();
      var starts = 0;
      await showGate(
        tester,
        setup,
        builder: (_) {
          starts++;
          return const SizedBox();
        },
      );
      await tester.pumpAndSettle();
      expect(find.text('安装 Git'), findsOneWidget);
      expect(find.text('重新检测'), findsOneWidget);
      expect(starts, 0);
      expect(setup.installations, 0);
      expect(tester.takeException(), isNull);
      expect(await quit(tester), true);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'Installer confirmation is not readiness; polling continues after completion',
    (tester) async {
      final setup = FakeGitSetup();
      await showGate(tester, setup);
      await tester.tap(find.text('安装 Git'));
      await tester.pumpAndSettle();
      expect(setup.installations, 1);
      expect(find.text('等待 Git 安装完成'), findsOneWidget);
      expect(find.textContaining('工作空间 /'), findsNothing);
      setup.status = installed;
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.text('工作空间 ${installed.path}'), findsOneWidget);
      final checks = setup.checks;
      await tester.pump(const Duration(seconds: 20));
      expect(setup.checks, checks);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Installer error stays visible and can be retried', (
    tester,
  ) async {
    final setup = FakeGitSetup()
      ..result = const GitInstallResult(
        requested: false,
        message: '系统暂时无法提供安装，请稍后重试。',
      );
    await showGate(tester, setup);
    await tester.tap(find.text('安装 Git'));
    await tester.pumpAndSettle();
    expect(find.text('系统暂时无法提供安装，请稍后重试。'), findsOneWidget);
    final checks = setup.checks;
    await tester.pump(const Duration(seconds: 15));
    expect(setup.checks, checks);
    setup.status = installed;
    await tester.tap(find.text('重新检测'));
    await tester.pumpAndSettle();
    expect(find.text('工作空间 ${installed.path}'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Cancelled setup can stop polling and retry the installer', (
    tester,
  ) async {
    final setup = FakeGitSetup();
    await showGate(tester, setup);
    await tester.tap(find.text('安装 Git'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('停止自动检测'));
    await tester.pumpAndSettle();
    final checks = setup.checks;
    await tester.pump(const Duration(seconds: 20));
    expect(setup.checks, checks);
    await tester.tap(find.text('安装 Git'));
    await tester.pumpAndSettle();
    expect(setup.installations, 2);
    expect(await quit(tester), true);
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 10));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Returning to the app detects tools installed elsewhere', (
    tester,
  ) async {
    final setup = FakeGitSetup();
    await showGate(tester, setup);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    setup.status = installed;
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(find.text('工作空间 ${installed.path}'), findsOneWidget);
    expect(setup.installations, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('Slow probes do not overlap and disposal ignores late results', (
    tester,
  ) async {
    final setup = FakeGitSetup();
    await showGate(tester, setup);
    await tester.tap(find.text('安装 Git'));
    await tester.pumpAndSettle();
    setup.pendingCheck = Completer<GitStatus>();
    await tester.pump(const Duration(seconds: 5));
    final checks = setup.checks;
    await tester.pump(const Duration(seconds: 15));
    expect(setup.checks, checks);
    expect(await quit(tester), true);
    await tester.pumpWidget(const SizedBox());
    setup.pendingCheck!.complete(installed);
    await tester.pump();
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'Repeated install clicks submit one request and quit remains available',
    (tester) async {
      final setup = FakeGitSetup()
        ..pendingInstall = Completer<GitInstallResult>();
      await showGate(tester, setup);
      await tester.tap(find.text('安装 Git'));
      await tester.pump();
      await tester.tap(find.text('安装 Git'));
      expect(setup.installations, 1);
      expect(await quit(tester), true);
      await tester.pumpWidget(const SizedBox());
      setup.pendingInstall!.complete(setup.result);
      await tester.pump();
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('Detection failure allows retry and never starts the desk', (
    tester,
  ) async {
    final setup = FakeGitSetup()..checkError = const DeskApiException('工具检查失败');
    await showGate(tester, setup);
    await tester.pumpAndSettle();
    expect(find.textContaining('工具检查失败'), findsOneWidget);
    expect(find.textContaining('工作空间 /'), findsNothing);
    setup.checkError = null;
    setup.status = installed;
    await tester.tap(find.text('重新检测'));
    await tester.pumpAndSettle();
    expect(find.text('工作空间 ${installed.path}'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'Quit between readiness and the next frame never starts a backend',
    (tester) async {
      final setup = FakeGitSetup()..pendingCheck = Completer<GitStatus>();
      var starts = 0;
      await showGate(
        tester,
        setup,
        builder: (_) {
          starts++;
          return const Text('工作空间');
        },
      );
      setup.pendingCheck!.complete(installed);
      await tester.idle();
      expect(starts, 0);
      expect(await quit(tester), true);
      await tester.pump();
      expect(starts, 0);
      expect(find.text('正在退出…'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'Long installations stop automatic polling but retain manual retry',
    (tester) async {
      final setup = FakeGitSetup();
      await showGate(tester, setup);
      await tester.tap(find.text('安装 Git'));
      await tester.pumpAndSettle();
      await tester.pump(const Duration(minutes: 30));
      await tester.pumpAndSettle();
      expect(find.textContaining('还未检测到安装完成'), findsOneWidget);
      expect(find.text('停止自动检测'), findsNothing);
      final checks = setup.checks;
      await tester.pump(const Duration(minutes: 1));
      expect(setup.checks, checks);
      setup.status = installed;
      await tester.tap(find.text('重新检测'));
      await tester.pumpAndSettle();
      expect(find.text('工作空间 ${installed.path}'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  test(
    'Native bridge rejects available Git without a valid executable',
    () async {
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        DeskApi.native,
        (call) async => {'available': true, 'path': 'git'},
      );
      addTearDown(
        () => messenger.setMockMethodCallHandler(DeskApi.native, null),
      );
      await expectLater(
        const GitSetup().check(),
        throwsA(isA<DeskApiException>()),
      );
    },
  );
}
