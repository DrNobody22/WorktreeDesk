import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:worktree_desk/appearance.dart';
import 'package:worktree_desk/appearance_panel.dart';
import 'package:worktree_desk/desk_api.dart';
import 'package:worktree_desk/dialogs.dart';

class _FakeApi implements DeskApi {
  final requests = <Map<String, dynamic>>[];
  int previews = 0;

  @override
  Future<dynamic> request(
    String path, {
    String method = 'GET',
    Object? body,
  }) async {
    requests.add({'path': path, 'method': method, 'body': body});
    if (path == '/api/preview') {
      previews++;
      return {
        'token': 'confirmation-$previews',
        'action': 'stage',
        'title': '暂存所选文件',
        'details': ['目录：/tmp/example-task', '分支：task/example'],
        'warnings': ['所选文件的暂存内容将会更新。'],
        'files': (body as Map)['files'],
        'expiresAt': DateTime.now()
            .add(const Duration(minutes: 5))
            .toIso8601String(),
      };
    }
    if (path == '/api/execute') {
      throw const DeskApiException('预览后状态已改变，本次未执行。');
    }
    throw StateError('Unexpected request: $path');
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Map<String, dynamic> _snapshot({bool managed = true}) => {
  'repo': {
    'id': 'repo-1',
    'path': '/tmp/example',
    'base': 'main',
    'managed': managed,
  },
  'branches': ['main', 'task/example'],
  'worktrees': [
    {
      'id': 'tree-1',
      'path': '/tmp/example-task',
      'branch': 'task/example',
      'main': false,
      'locked': false,
      'missing': false,
      'readOnly': !managed,
      'owner': 'desk',
      'staged': 0,
      'files': [
        {
          'path': 'lib/main.dart',
          'index': ' ',
          'working': 'M',
          'untracked': false,
        },
        {'path': 'notes.md', 'index': '?', 'working': '?', 'untracked': true},
      ],
    },
  ],
};

Future<void> _openAction(
  WidgetTester tester,
  _FakeApi api, {
  bool managed = true,
  Future<void> Function()? onChanged,
}) async {
  await tester.binding.setSurfaceSize(const Size(1200, 1000));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () => showActionDialog(
              context,
              api: api,
              snapshot: _snapshot(managed: managed),
              action: 'stage',
              worktreeId: 'tree-1',
              onChanged: onChanged ?? () async {},
            ),
            child: const Text('打开暂存'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('打开暂存'));
  await tester.pumpAndSettle();
}

const _ack = '我已核对来源、目标、目录及影响，并已暂停相关写入任务。';

Future<void> _previewSelectedFile(WidgetTester tester) async {
  await tester.tap(find.widgetWithText(CheckboxListTile, 'lib/main.dart'));
  await tester.pumpAndSettle();
  await tester.tap(find.widgetWithText(FilledButton, '预览暂存所选文件'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'selected files require preview and explicit acknowledgement before execution',
    (tester) async {
      final api = _FakeApi();
      await _openAction(tester, api);
      expect(api.requests, isEmpty);
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, '预览暂存所选文件'))
            .onPressed,
        isNull,
      );

      await _previewSelectedFile(tester);
      expect(api.requests, hasLength(1));
      expect(api.requests.single['path'], '/api/preview');
      expect((api.requests.single['body'] as Map)['files'], ['lib/main.dart']);
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, '确认暂存所选文件'))
            .onPressed,
        isNull,
      );

      await tester.ensureVisible(find.widgetWithText(CheckboxListTile, _ack));
      await tester.tap(find.widgetWithText(CheckboxListTile, _ack));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, '确认暂存所选文件'))
            .onPressed,
        isNotNull,
      );
      expect(api.requests, hasLength(1));

      await tester.tap(find.widgetWithText(TextButton, '取消'));
      await tester.pumpAndSettle();
      expect(
        api.requests.where((call) => call['path'] == '/api/execute'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'failed execution invalidates token and requires a fresh preview',
    (tester) async {
      final api = _FakeApi();
      var refreshes = 0;
      await _openAction(
        tester,
        api,
        onChanged: () async {
          refreshes++;
        },
      );
      await _previewSelectedFile(tester);
      await tester.ensureVisible(find.widgetWithText(CheckboxListTile, _ack));
      await tester.tap(find.widgetWithText(CheckboxListTile, _ack));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, '确认暂存所选文件'));
      await tester.pumpAndSettle();

      expect(refreshes, 1);
      expect(api.requests, hasLength(2));
      expect(api.requests.last['body'], {'token': 'confirmation-1'});
      expect(find.widgetWithText(FilledButton, '确认暂存所选文件'), findsNothing);
      expect(
        find.byWidgetPredicate(
          (widget) =>
              widget is SelectableText &&
              (widget.data ?? '').contains('本次确认已失效'),
        ),
        findsOneWidget,
      );

      await tester.tap(find.widgetWithText(FilledButton, '预览暂存所选文件'));
      await tester.pumpAndSettle();
      expect(api.previews, 2);
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, '确认暂存所选文件'))
            .onPressed,
        isNull,
      );
      await tester.ensureVisible(find.widgetWithText(CheckboxListTile, _ack));
      await tester.tap(find.widgetWithText(CheckboxListTile, _ack));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, '确认暂存所选文件'));
      await tester.pumpAndSettle();
      final executions = api.requests
          .where((call) => call['path'] == '/api/execute')
          .toList();
      expect(executions.map((call) => (call['body'] as Map)['token']), [
        'confirmation-1',
        'confirmation-2',
      ]);
      expect(refreshes, 2);
    },
  );

  testWidgets('read only repository cannot request a write preview', (
    tester,
  ) async {
    final api = _FakeApi();
    await _openAction(tester, api, managed: false);
    await tester.tap(find.widgetWithText(CheckboxListTile, 'lib/main.dart'));
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<FilledButton>(find.widgetWithText(FilledButton, '预览暂存所选文件'))
          .onPressed,
      isNull,
    );
    expect(api.requests, isEmpty);
  });

  testWidgets(
    'appearance cancellation restores saved settings at narrow panel width',
    (tester) async {
      final previews = <Map<String, dynamic>>[];
      var cancelled = false;
      await tester.binding.setSurfaceSize(const Size(1000, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 330,
              child: AppearancePanel(
                initialValue: defaultAppearance,
                onPreview: previews.add,
                onSave: (_) async {},
                onCancel: () => cancelled = true,
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Nord 深色'));
      await tester.pumpAndSettle();
      expect(previews.last['canvasBackground'], '#2e3440');
      await tester.tap(find.widgetWithText(OutlinedButton, '取消'));
      await tester.pumpAndSettle();
      expect(cancelled, isTrue);
      expect(previews.last, defaultAppearance);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('appearance save failure preserves draft for retry', (
    tester,
  ) async {
    var saves = 0;
    await tester.binding.setSurfaceSize(const Size(1000, 900));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 330,
            child: AppearancePanel(
              initialValue: defaultAppearance,
              onPreview: (_) {},
              onSave: (value) async {
                saves++;
                expect(value['canvasBackground'], '#2e3440');
                throw const DeskApiException('磁盘暂时不可写');
              },
              onCancel: () {},
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Nord 深色'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, '保存外观'));
    await tester.pumpAndSettle();
    expect(saves, 1);
    expect(find.textContaining('草稿已保留'), findsOneWidget);
    expect(
      tester
          .widget<FilledButton>(find.widgetWithText(FilledButton, '保存外观'))
          .onPressed,
      isNotNull,
    );
    await tester.tap(find.widgetWithText(FilledButton, '保存外观'));
    await tester.pumpAndSettle();
    expect(saves, 2);
    expect(tester.takeException(), isNull);
  });
}
