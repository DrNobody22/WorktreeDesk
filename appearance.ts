/** Shared display-only preferences. These values never become Git arguments. */
export interface Appearance {
  canvasBackground: string;
  chromeBackground: string;
  nodeBackground: string;
  repositoryBackground: string;
  nodeBorderColor: string;
  nodeShape: 'rounded' | 'square';
  edgeColor: string;
  edgeType: 'bezier' | 'straight' | 'step' | 'smoothstep';
  edgePattern: 'solid' | 'dashed' | 'dotted';
  edgeWidth: number;
  titleColor: string;
  branchColor: string;
  pathColor: string;
  commitColor: string;
  countColor: string;
  labelColor: string;
  statusColor: string;
  snapEnabled: boolean;
  gridSize: number;
}

export const DEFAULT_APPEARANCE: Appearance = Object.freeze({
  canvasBackground: '#f6f7f1', chromeBackground: '#e7ede2', nodeBackground: '#fffefa', repositoryBackground: '#edf2e7',
  nodeBorderColor: '#a0b399', nodeShape: 'rounded', edgeColor: '#78916f', edgeType: 'bezier',
  edgePattern: 'solid', edgeWidth: 1.5, titleColor: '#233d3b', branchColor: '#31594a',
  pathColor: '#51664f', commitColor: '#566751', countColor: '#3f5e4b', labelColor: '#56654d',
  statusColor: '#3e654e', snapEnabled: false, gridSize: 20,
});

const COLOR_KEYS = ['canvasBackground', 'chromeBackground', 'nodeBackground', 'repositoryBackground', 'nodeBorderColor', 'edgeColor', 'titleColor', 'branchColor', 'pathColor', 'commitColor', 'countColor', 'labelColor', 'statusColor'] as const;
const ALL_KEYS = new Set<string>([...COLOR_KEYS, 'nodeShape', 'edgeType', 'edgePattern', 'edgeWidth', 'snapEnabled', 'gridSize']);

export function parseAppearance(value: unknown): Appearance {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('外观设置必须是完整的设置对象。');
  const data = value as Record<string, unknown>;
  if (Object.keys(data).length !== ALL_KEYS.size || Object.keys(data).some(key => !ALL_KEYS.has(key)) || [...ALL_KEYS].some(key => !Object.hasOwn(data, key))) throw new Error('外观设置包含未知字段或缺少必需字段。');
  const colors = {} as Pick<Appearance, typeof COLOR_KEYS[number]>;
  for (const key of COLOR_KEYS) {
    if (typeof data[key] !== 'string' || data[key].length !== 7 || !/^#[0-9a-fA-F]{6}$/.test(data[key])) throw new Error('外观颜色必须使用 #RRGGBB 格式，不能包含其他样式。');
    colors[key] = data[key].toLowerCase();
  }
  if (data.nodeShape !== 'rounded' && data.nodeShape !== 'square') throw new Error('节点形状无效。');
  if (!['bezier', 'straight', 'step', 'smoothstep'].includes(data.edgeType as string)) throw new Error('连线类型无效。');
  if (!['solid', 'dashed', 'dotted'].includes(data.edgePattern as string)) throw new Error('连线样式无效。');
  if (typeof data.edgeWidth !== 'number' || !Number.isFinite(data.edgeWidth) || data.edgeWidth < 1 || data.edgeWidth > 5) throw new Error('连线粗细必须是 1 到 5 之间的数值。');
  if (typeof data.snapEnabled !== 'boolean') throw new Error('网格吸附开关必须是布尔值。');
  if (typeof data.gridSize !== 'number' || !Number.isInteger(data.gridSize) || data.gridSize < 8 || data.gridSize > 80) throw new Error('网格大小必须是 8 到 80 之间的整数。');
  return { ...colors, nodeShape: data.nodeShape, edgeType: data.edgeType as Appearance['edgeType'], edgePattern: data.edgePattern as Appearance['edgePattern'], edgeWidth: data.edgeWidth, snapEnabled: data.snapEnabled, gridSize: data.gridSize };
}

export const APPEARANCE_PRESETS: { id: string; name: string; description: string; appearance: Appearance }[] = [
  { id: 'soft-green', name: '柔和绿', description: '延续当前的暖白与浅绿，搭配清晰的深绿文字。', appearance: { ...DEFAULT_APPEARANCE } },
  { id: 'classic-light', name: '经典浅色', description: '浅灰画布、白色节点与蓝灰连线，适合日常使用。', appearance: {
    ...DEFAULT_APPEARANCE, canvasBackground: '#f1f3f5', chromeBackground: '#dfe5eb', nodeBackground: '#ffffff', repositoryBackground: '#e9eef5', nodeBorderColor: '#8797a8',
    edgeColor: '#6b7f95', edgeType: 'smoothstep', titleColor: '#202b38', branchColor: '#275d8a', pathColor: '#536170', commitColor: '#515d6c', countColor: '#344658', labelColor: '#536170', statusColor: '#3e6650',
  } },
  { id: 'github', name: 'GitHub 简洁', description: '接近 GitHub 的白灰与蓝色，采用方角节点和直线。', appearance: {
    ...DEFAULT_APPEARANCE, canvasBackground: '#f6f8fa', chromeBackground: '#e1e6ed', nodeBackground: '#ffffff', repositoryBackground: '#eef2f6', nodeBorderColor: '#8c959f', nodeShape: 'square',
    edgeColor: '#6e7781', edgeType: 'straight', edgeWidth: 1, titleColor: '#1f2328', branchColor: '#0969da', pathColor: '#59636e', commitColor: '#59636e', countColor: '#1f2328', labelColor: '#59636e', statusColor: '#1a7f37',
  } },
  { id: 'nord', name: 'Nord 深色', description: '蓝灰深色画布与明亮文字，保留柔和的青色连线。', appearance: {
    ...DEFAULT_APPEARANCE, canvasBackground: '#2e3440', chromeBackground: '#434c5e', nodeBackground: '#3b4252', repositoryBackground: '#434c5e', nodeBorderColor: '#7e90a8',
    edgeColor: '#88c0d0', edgeType: 'bezier', edgeWidth: 2, titleColor: '#eceff4', branchColor: '#a9d3d2', pathColor: '#d8dee9', commitColor: '#c5d8e8', countColor: '#ebcb8b', labelColor: '#d8dee9', statusColor: '#b7d19f',
  } },
  { id: 'solarized', name: 'Solarized 暖色', description: '米色背景、墨蓝文字与青色连线，呈现温暖的纸面感。', appearance: {
    ...DEFAULT_APPEARANCE, canvasBackground: '#fdf6e3', chromeBackground: '#eee8d5', nodeBackground: '#fffdf5', repositoryBackground: '#eee8d5', nodeBorderColor: '#9b8b65',
    edgeColor: '#7c744f', edgeType: 'smoothstep', titleColor: '#073642', branchColor: '#006c75', pathColor: '#536970', commitColor: '#536970', countColor: '#075f77', labelColor: '#536970', statusColor: '#526500',
  } },
];

/** Upgrade only the former complete 18-field format; all other validation stays strict.
 * For an older open page, supplying currentChrome preserves the server's newer field.
 */
export function migrateAppearance(value: unknown, currentChrome?: string): Appearance {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.hasOwn(value, 'chromeBackground')) return parseAppearance(value);
  const appearance = parseAppearance({ ...value, chromeBackground: currentChrome ?? DEFAULT_APPEARANCE.chromeBackground });
  if (currentChrome !== undefined) return appearance;
  const originalKeys = [...ALL_KEYS].filter(key => key !== 'chromeBackground') as (keyof Appearance)[];
  const preset = APPEARANCE_PRESETS.find(item => originalKeys.every(key => appearance[key] === item.appearance[key]));
  if (preset) return { ...appearance, chromeBackground: preset.appearance.chromeBackground };
  const channels = appearance.canvasBackground.slice(1).match(/../g)!.map(channel => parseInt(channel, 16));
  const brightness = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  const chrome = channels.map(channel => Math.round(brightness < 150 ? channel + (255 - channel) * 0.2 : channel * 0.88));
  return { ...appearance, chromeBackground: '#' + chrome.map(channel => channel.toString(16).padStart(2, '0')).join('') };
}
