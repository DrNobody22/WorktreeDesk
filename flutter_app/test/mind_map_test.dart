import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:worktree_desk/appearance.dart';
import 'package:worktree_desk/mind_map.dart';

void main() {
  test('alignment matches centers and edges without moving peers', () {
    final peers = <String, Rect>{
      'a': const Rect.fromLTWH(200, 800, 60, 40),
      'b': const Rect.fromLTWH(900, 300, 60, 40),
    };
    final result = snapMindMapNode(
      id: 'moving',
      position: const Offset(197, 295),
      size: const Size(60, 40),
      others: peers,
      threshold: 8,
    );
    expect(result.position, const Offset(200, 300));
    expect(result.vertical, 230);
    expect(result.horizontal, 320);
    expect(peers['a'], const Rect.fromLTWH(200, 800, 60, 40));
    expect(peers['b'], const Rect.fromLTWH(900, 300, 60, 40));
  });

  test('alignment respects screen distance and rejects invalid peers', () {
    const position = Offset(194, 20);
    final peers = <String, Rect>{
      'other': const Rect.fromLTWH(100, 400, 100, 40),
      'unmeasured': const Rect.fromLTWH(200, 20, 0, 40),
      'moving': const Rect.fromLTWH(200, 20, 80, 40),
    };
    MindMapSnap snap(double threshold) => snapMindMapNode(
      id: 'moving',
      position: position,
      size: const Size(80, 40),
      others: peers,
      threshold: threshold,
    );
    expect(snap(8).position, const Offset(200, 20));
    expect(snap(4).position, position);
    expect(snap(double.nan).position, position);
  });

  testWidgets(
    'small Mac canvas lays out, selects and preserves display names',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(450, 500));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      String? selected;
      Map<String, dynamic>? saved;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MindMap(
              snapshot: _snapshot,
              layout: const {
                'positions': {},
                'names': {'tree-a': '设计任务'},
              },
              appearance: defaultAppearance,
              onSelect: (id) => selected = id,
              onLayoutChanged: (value) => saved = value,
              onAction: (action, id) {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('设计任务'), findsOneWidget);
      await tester.tap(find.text('设计任务'));
      await tester.pumpAndSettle();
      expect(selected, 'tree-a');
      expect(saved?['names']['tree-a'], '设计任务');
      expect(
        saved?['positions'].keys,
        containsAll(['repository', 'tree-a', 'tree-b']),
      );
    },
  );

  testWidgets('panorama capture includes distant nodes at any viewport zoom', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(450, 500));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final key = GlobalKey<MindMapState>();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MindMap(
            key: key,
            snapshot: _snapshot,
            layout: const {
              'positions': {
                'repository': {'x': 0, 'y': 0},
                'tree-a': {'x': -800, 'y': 0},
                'tree-b': {'x': 800, 'y': 0},
              },
              'names': {},
            },
            appearance: defaultAppearance,
            onSelect: (_) {},
            onLayoutChanged: (_) {},
            onAction: (action, id) {},
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    key.currentState!.zoom(10);
    await tester.pumpAndSettle();
    final pending = key.currentState!.capturePng();
    await tester.pump();
    await tester.runAsync(() async {
      final bytes = await pending;
      final codec = await ui.instantiateImageCodec(bytes);
      final frame = await codec.getNextFrame();
      expect(frame.image.width, greaterThan(3500));
      expect(frame.image.height, greaterThan(600));
      final pixels = await frame.image.toByteData(
        format: ui.ImageByteFormat.rawRgba,
      );
      // The right-hand card is far outside the zoomed viewport, but still painted.
      final x = ((800 + 800 + 54 + 5) * 2).round();
      final y = ((54 + 80) * 2).round();
      final index = (y * frame.image.width + x) * 4;
      expect(pixels!.getUint8(index), 255);
      expect(pixels.getUint8(index + 1), 254);
      expect(pixels.getUint8(index + 2), 250);
      frame.image.dispose();
      codec.dispose();
    });
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'dragging a card saves its world position and preserves other nodes',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 650));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      Map<String, dynamic>? saved;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MindMap(
              snapshot: _snapshot,
              layout: const {
                'positions': {
                  'repository': {'x': 80, 'y': 160},
                  'tree-a': {'x': 450, 'y': 50},
                  'tree-b': {'x': 450, 'y': 350},
                },
                'names': {'tree-a': '移动这张卡片'},
                'viewport': {'x': 0, 'y': 0, 'zoom': 1},
              },
              appearance: defaultAppearance,
              onSelect: (_) {},
              onLayoutChanged: (value) => saved = value,
              onAction: (action, id) {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.drag(find.text('移动这张卡片'), const Offset(30, 65));
      await tester.pumpAndSettle();
      expect(saved, isNotNull);
      expect(saved!['positions']['tree-a']['x'], greaterThan(450));
      expect(saved!['positions']['tree-a']['y'], greaterThan(50));
      expect(saved!['positions']['tree-b'], {'x': 450.0, 'y': 350.0});
      expect(saved!['positions']['repository'], {'x': 80.0, 'y': 160.0});
      expect(saved!['names']['tree-a'], '移动这张卡片');
      expect(saved!['viewport']['zoom'], 1);
      expect(tester.takeException(), isNull);
    },
  );
}

const _snapshot = <String, dynamic>{
  'repo': {'id': 'repo', 'name': 'Worktree Desk', 'managed': false},
  'worktrees': [
    {
      'id': 'tree-a',
      'path': '/Users/test/projects/WorktreeDesk',
      'branch': 'main',
      'head': '0123456789abcdef',
      'main': true,
      'owner': 'external',
      'readOnly': true,
      'staged': 0,
      'unstaged': 2,
      'untracked': 1,
      'ahead': 0,
      'behind': 0,
    },
    {
      'id': 'tree-b',
      'path': '/Users/test/projects/WorktreeDesk-design',
      'branch': 'feature/native-macos-application',
      'head': 'fedcba9876543210',
      'main': false,
      'owner': 'desk',
      'readOnly': true,
      'staged': 3,
      'unstaged': 0,
      'untracked': 0,
      'ahead': 3,
      'behind': 1,
    },
  ],
};
