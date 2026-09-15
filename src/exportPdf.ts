import { getNodesBounds, type Node } from '@xyflow/react';
import { toCanvas } from 'html-to-image';
import { jsPDF } from 'jspdf';
import type { Appearance } from '../appearance';
import type { Snapshot } from '../shared';

interface PanoramaInput {
  viewport: HTMLElement;
  nodes: Node[];
  snapshot: Snapshot;
  appearance: Appearance;
}

const timestamp = (date: Date) => date.toLocaleString('zh-CN', { hour12: false });
const filenameDate = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
};

function fitText(context: CanvasRenderingContext2D, text: string, width: number): string {
  if (context.measureText(text).width <= width) return text;
  const letters = Array.from(text);
  while (letters.length && context.measureText(`${letters.join('')}…`).width > width) letters.pop();
  return `${letters.join('')}…`;
}

/** Render a separate image of the whole flow; the live viewport and saved layout stay untouched. */
export async function exportPanoramaPdf({ viewport, nodes, snapshot, appearance }: PanoramaInput): Promise<string> {
  if (!nodes.length || nodes.some(node => !(node.measured?.width || node.width) || !(node.measured?.height || node.height))) {
    throw new Error('工作树布局尚未准备好，请稍后再导出。');
  }
  await document.fonts.ready;
  const bounds = getNodesBounds(nodes);
  let minX = bounds.x, minY = bounds.y, maxX = bounds.x + bounds.width, maxY = bounds.y + bounds.height;
  // Curves can extend beyond the node rectangles, so include their actual SVG bounds.
  for (const path of viewport.querySelectorAll<SVGGraphicsElement>('.react-flow__edge-path')) {
    const edge = path.getBBox();
    minX = Math.min(minX, edge.x); minY = Math.min(minY, edge.y);
    maxX = Math.max(maxX, edge.x + edge.width); maxY = Math.max(maxY, edge.y + edge.height);
  }
  const width = Math.max(800, maxX - minX + 112), height = Math.max(360, maxY - minY + 112);
  // Bound memory for widely spread layouts while keeping every node on a single page.
  const scale = Math.min(1, 3600 / width, 3600 / height);
  const graphWidth = Math.ceil(width * scale), graphHeight = Math.ceil(height * scale);
  const pageWidth = Math.max(640, graphWidth), headerHeight = 112, footerHeight = 48;
  const pageHeight = graphHeight + headerHeight + footerHeight;
  const ratio = Math.min(2, Math.sqrt(16_000_000 / (pageWidth * pageHeight)));
  const translateX = (width - (maxX - minX)) / 2 - minX;
  const translateY = (height - (maxY - minY)) / 2 - minY;
  const options = {
    width: graphWidth, height: graphHeight, pixelRatio: ratio, skipFonts: true,
    style: {
      transformOrigin: '0 0',
      transform: `translate(${translateX * scale}px, ${translateY * scale}px) scale(${scale})`,
      width: `${graphWidth}px`, height: `${graphHeight}px`,
    },
    filter: (element: HTMLElement) => !element.classList?.contains('react-flow__handle')
      && !element.classList?.contains('alignment-guides')
      && !element.classList?.contains('react-flow__nodesselection'),
  };
  let graph: HTMLCanvasElement | undefined;
  let page: HTMLCanvasElement | undefined;
  try {
    graph = await toCanvas(viewport, options);
    const center = nodes.find(node => node.id === 'repository') || nodes[0];
    const sampleX = Math.floor((center.position.x + (center.measured?.width || center.width || 0) / 2 + translateX) * scale * ratio);
    const sampleY = Math.floor((center.position.y + (center.measured?.height || center.height || 0) / 2 + translateY) * scale * ratio);
    const hasContent = (canvas: HTMLCanvasElement) => (canvas.getContext('2d')?.getImageData(Math.min(canvas.width - 1, sampleX), Math.min(canvas.height - 1, sampleY), 1, 1).data[3] || 0) > 0;
    // WebKit may need a second render before an SVG foreignObject is ready.
    if (!hasContent(graph)) {
      graph.width = graph.height = 1;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      graph = await toCanvas(viewport, options);
    }
    if (!hasContent(graph)) throw new Error('未能生成全景图像，请稍后重试。');

    page = document.createElement('canvas');
    page.width = Math.ceil(pageWidth * ratio); page.height = Math.ceil(pageHeight * ratio);
    const context = page.getContext('2d');
    if (!context) throw new Error('浏览器无法创建 PDF 图像，请重新打开页面后重试。');
    context.scale(ratio, ratio);
    context.fillStyle = appearance.canvasBackground;
    context.fillRect(0, 0, pageWidth, pageHeight);

    const gap = appearance.gridSize * scale;
    if (gap >= 6) {
      context.fillStyle = appearance.edgeColor;
      context.globalAlpha = .45;
      const offsetX = (pageWidth - graphWidth) / 2;
      const startX = ((translateX * scale + offsetX) % gap + gap) % gap;
      const startY = ((translateY * scale) % gap + gap) % gap;
      for (let x = startX; x < pageWidth; x += gap) for (let y = startY; y < graphHeight; y += gap) {
        context.beginPath(); context.arc(x, headerHeight + y, Math.max(.35, scale * .5), 0, Math.PI * 2); context.fill();
      }
      context.globalAlpha = 1;
    }
    context.drawImage(graph, (pageWidth - graphWidth) / 2, headerHeight, graphWidth, graphHeight);

    context.fillStyle = appearance.chromeBackground;
    context.fillRect(0, 0, pageWidth, headerHeight);
    context.fillRect(0, pageHeight - footerHeight, pageWidth, footerHeight);
    context.strokeStyle = appearance.nodeBorderColor; context.lineWidth = 1;
    context.beginPath(); context.moveTo(0, headerHeight); context.lineTo(pageWidth, headerHeight);
    context.moveTo(0, pageHeight - footerHeight); context.lineTo(pageWidth, pageHeight - footerHeight); context.stroke();
    const font = getComputedStyle(viewport).fontFamily;
    context.textBaseline = 'alphabetic';
    context.fillStyle = appearance.titleColor; context.font = `600 24px ${font}`;
    context.fillText(fitText(context, `工作树全景 · ${snapshot.repo.name}`, pageWidth - 56), 28, 38);
    context.fillStyle = appearance.pathColor; context.font = `12px ${font}`;
    context.fillText(fitText(context, snapshot.repo.path, pageWidth - 56), 28, 64);
    context.fillStyle = appearance.labelColor; context.font = `11px ${font}`;
    const summary = `${snapshot.worktrees.length} 个工作树  ·  比较基准 ${snapshot.repo.base || '未选择'}  ·  Git 状态 ${timestamp(new Date(snapshot.updatedAt))}`;
    context.fillText(fitText(context, summary, pageWidth - 56), 28, 88);
    const now = new Date();
    context.fillText('连线仅表示仓库归属', 28, pageHeight - 19);
    context.textAlign = 'right';
    context.fillText(`Worktree Desk  ·  导出于 ${timestamp(now)}`, pageWidth - 28, pageHeight - 19);

    const pdf = new jsPDF({ orientation: pageWidth >= pageHeight ? 'landscape' : 'portrait', unit: 'pt', format: [pageWidth * .75, pageHeight * .75], compress: true });
    pdf.setProperties({ title: `${snapshot.repo.name} - 工作树全景`, subject: '工作树布局与 Git 状态快照', creator: 'Worktree Desk' });
    pdf.addImage(page, 'PNG', 0, 0, pageWidth * .75, pageHeight * .75, undefined, 'FAST');
    const name = snapshot.repo.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80) || 'WorktreeDesk';
    const filename = `${name}-工作树全景-${filenameDate(now)}.pdf`;
    await pdf.save(filename, { returnPromise: true });
    return filename;
  } finally {
    if (graph) graph.width = graph.height = 1;
    if (page) page.width = page.height = 1;
  }
}
