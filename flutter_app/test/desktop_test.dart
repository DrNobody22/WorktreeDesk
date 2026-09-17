import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:worktree_desk/appearance.dart';
import 'package:worktree_desk/desk_api.dart';
import 'package:worktree_desk/main.dart';

final fixtureRepo = <String, dynamic>{
  'id': 'test-repo',
  'name': '演示仓库',
  'path': '/tmp/worktree-desk-demo',
  'commonDir': '/tmp/worktree-desk-demo/.git',
  'managed': false,
  'base': 'main',
};
Map<String, dynamic> fixtureTree(
  String id,
  String branch, {
  bool main = false,
}) => {
  'id': id,
  'path': '/tmp/$id',
  'branch': branch,
  'head': 'abc123456789',
  'main': main,
  'locked': false,
  'missing': false,
  'readOnly': true,
  'owner': 'external',
  'staged': 0,
  'unstaged': 0,
  'untracked': 0,
  'ahead': 0,
  'behind': 0,
  'files': <dynamic>[],
  'fingerprint': id,
};

class FakeApi extends DeskApi {
  final calls = <String>[];
  @override
  bool get isRunning => true;
  @override
  Future<void> start() async {}
  @override
  Future<void> shutdown() async {}
  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Object? body,
  }) async {
    calls.add('$method $path');
    if (path == '/api/repos')
      return {
        'repos': [fixtureRepo],
      };
    if (path == '/api/appearance') return Map.of(defaultAppearance);
    if (path.endsWith('/snapshot'))
      return {
        'repo': fixtureRepo,
        'worktrees': [
          fixtureTree('main-tree', 'main', main: true),
          fixtureTree('feature-tree', 'feature/native'),
        ],
        'branches': ['main', 'feature/native'],
        'updatedAt': '2026-09-17T03:00:00Z',
      };
    if (path.endsWith('/layout'))
      return {'positions': <String, dynamic>{}, 'names': <String, dynamic>{}};
    throw StateError('Unexpected request $method $path');
  }
}

class UnavailableRepoApi extends FakeApi {
  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Object? body,
  }) async {
    if (path.endsWith('/snapshot')) throw const DeskApiException('仓库目录已移动');
    return super.request(path, method: method, body: body);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('Missing repository still allows removing its list entry', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1200, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(
      MaterialApp(home: DeskHome(api: UnavailableRepoApi())),
    );
    await tester.pumpAndSettle();
    expect(find.text('仓库目录已移动'), findsOneWidget);
    expect(find.text('从列表取消显示'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'Desktop loads read-only repository, detail panel and appearance without Git writes',
    (tester) async {
      tester.view.physicalSize = const Size(1440, 900);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final api = FakeApi();
      await tester.pumpWidget(MaterialApp(home: DeskHome(api: api)));
      await tester.pumpAndSettle();
      expect(find.text('工作树全景'), findsOneWidget);
      expect(find.text('演示仓库'), findsWidgets);
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('feature/native').first);
      await tester.pumpAndSettle();
      expect(find.text('工作树详情'), findsOneWidget);
      expect(find.text('安全移除工作树'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.tap(find.text('外观'));
      await tester.pumpAndSettle();
      expect(find.text('保存外观'), findsOneWidget);
      expect(
        api.calls
            .where(
              (c) =>
                  c.contains('/api/preview') ||
                  c.contains('/api/execute') ||
                  c.startsWith('PATCH'),
            )
            .toList(),
        isEmpty,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets('Minimum window remains usable with inspector', (tester) async {
    tester.view.physicalSize = const Size(1000, 650);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(home: DeskHome(api: FakeApi())));
    await tester.pumpAndSettle();
    await tester.tap(find.text('feature/native').first);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('Native quit callback completes graceful backend shutdown', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(1440, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(MaterialApp(home: DeskHome(api: FakeApi())));
    await tester.pumpAndSettle();
    Object? response;
    final data = const StandardMethodCodec().encodeMethodCall(
      const MethodCall('quitRequested'),
    );
    await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
      'worktree_desk/native',
      data,
      (result) {
        response = const StandardMethodCodec().decodeEnvelope(result!);
      },
    );
    await tester.pumpAndSettle();
    expect(response, true);
    await tester.pumpWidget(const SizedBox());
  });
}
