import React, { useRef, useState } from 'react';
import { APPEARANCE_PRESETS, DEFAULT_APPEARANCE, type Appearance } from '../appearance';

const colorFields = [
  ['canvasBackground', '点阵区域背景'], ['chromeBackground', '上下栏背景'],
  ['nodeBackground', '工作树背景'],
  ['repositoryBackground', '中心仓库背景'], ['nodeBorderColor', '节点边框'],
  ['edgeColor', '连线颜色'], ['titleColor', '标题文字'],
  ['branchColor', '分支文字'], ['pathColor', '目录文字'],
  ['commitColor', '提交编号'], ['countColor', '文件数量'],
  ['labelColor', '说明与标签'], ['statusColor', '状态文字'],
] as const;
type ColorKey = typeof colorFields[number][0];
const isColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);
const sameAppearance = (left: Appearance, right: Appearance) => Object.keys(DEFAULT_APPEARANCE).every(key => {
  const a = left[key as keyof Appearance], b = right[key as keyof Appearance];
  return typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b;
});

export function AppearancePanel({ saved, onPreview, onSave, onCancel, busy }: {
  saved: Appearance;
  onPreview: (appearance: Appearance) => void;
  onSave: (appearance: Appearance) => Promise<Appearance>;
  onCancel: () => void;
  busy: boolean;
}) {
  const [draft, setDraft] = useState<Appearance>({ ...saved });
  const [saveError, setSaveError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const lastPreview = useRef<Appearance>({ ...saved });
  const saving = useRef(false);
  const dirty = !sameAppearance(draft, saved);
  const invalidColors = colorFields.filter(([key]) => !isColor(draft[key]));
  const invalidNumbers = !Number.isFinite(draft.edgeWidth) || draft.edgeWidth < 1 || draft.edgeWidth > 5 || !Number.isInteger(draft.gridSize) || draft.gridSize < 8 || draft.gridSize > 80;
  const invalid = invalidColors.length > 0 || invalidNumbers;
  const update = (next: Appearance) => {
    setDraft(next); setSaveError(''); setSavedMessage('');
    const valid = { ...next };
    colorFields.forEach(([key]) => { if (!isColor(valid[key])) valid[key] = lastPreview.current[key]; });
    if (!Number.isFinite(valid.edgeWidth) || valid.edgeWidth < 1 || valid.edgeWidth > 5) valid.edgeWidth = lastPreview.current.edgeWidth;
    if (!Number.isInteger(valid.gridSize) || valid.gridSize < 8 || valid.gridSize > 80) valid.gridSize = lastPreview.current.gridSize;
    lastPreview.current = valid;
    onPreview(valid);
  };
  const setValue = <K extends keyof Appearance>(key: K, value: Appearance[K]) => update({ ...draft, [key]: value });
  const colorControl = (key: ColorKey, label: string) => <div className="appearance-color-row" key={key}>
    <label htmlFor={`appearance-${key}`}>{label}</label>
    <div className={`appearance-color-control ${!isColor(draft[key]) ? 'is-invalid' : ''}`}>
      <input type="color" aria-label={`${label}选色器`} value={isColor(draft[key]) ? draft[key] : lastPreview.current[key]} disabled={busy} onChange={event => setValue(key, event.target.value.toUpperCase())}/>
      <input id={`appearance-${key}`} className="appearance-hex" aria-label={`${label} HEX`} aria-invalid={!isColor(draft[key])} maxLength={7} spellCheck={false} autoComplete="off" value={draft[key]} disabled={busy} onChange={event => setValue(key, event.target.value.toUpperCase())}/>
    </div>
  </div>;
  const save = async () => {
    if (invalid || saving.current || busy) return;
    saving.current = true; setSaveError(''); setSavedMessage('');
    try { const result = await onSave({ ...draft }); setDraft({ ...result }); lastPreview.current = { ...result }; setSavedMessage('已保存，所有仓库均使用此外观。'); }
    catch (error) { setSaveError(error instanceof Error ? error.message : '外观保存失败，请稍后重试。'); }
    finally { saving.current = false; }
  };
  return <aside className="appearance-panel" id="appearance-panel" aria-label="外观设置">
    <div className="appearance-heading"><div><span className="eyebrow">个性化你的桌面</span><h2>外观 <span>{dirty ? '预览中' : '已保存'}</span></h2></div><button className="icon-button" aria-label="关闭外观并取消未保存更改" title="关闭并取消未保存更改" disabled={busy} onClick={onCancel}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m6 6 12 12M6 18 18 6"/></svg></button></div>
    <p className="appearance-intro">实时预览。保存后用于这台 Mac 上的所有仓库。</p>
    <div className="appearance-scroll">
      <section className="appearance-section"><h3>区域背景</h3>{colorFields.slice(0, 2).map(([key, label]) => colorControl(key, label))}<p className="appearance-helper">点阵区域独立调色；上下栏对应标题区和底部工具栏。</p></section>
      <section className="appearance-section"><div className="appearance-section-heading"><h3>选择预设</h3><span>也可以自由调整</span></div><div className="appearance-presets">{APPEARANCE_PRESETS.map(preset => <button key={preset.id} className={`appearance-preset ${sameAppearance(draft, preset.appearance) ? 'is-active' : ''}`} aria-pressed={sameAppearance(draft, preset.appearance)} disabled={busy} title={preset.description} onClick={() => update({ ...preset.appearance })}>
        <span className="preset-preview" style={{ background: `linear-gradient(to bottom, ${preset.appearance.chromeBackground} 0 6px, ${preset.appearance.canvasBackground} 6px calc(100% - 6px), ${preset.appearance.chromeBackground} calc(100% - 6px) 100%)` }}><span className="preset-card small" style={{ backgroundColor: preset.appearance.repositoryBackground, borderColor: preset.appearance.nodeBorderColor, borderRadius: preset.appearance.nodeShape === 'square' ? 0 : 4 }}/><span className="preset-connector" style={{ backgroundColor: preset.appearance.edgeColor }}/><span className="preset-card" style={{ backgroundColor: preset.appearance.nodeBackground, borderColor: preset.appearance.nodeBorderColor, borderRadius: preset.appearance.nodeShape === 'square' ? 0 : 4 }}><i style={{ backgroundColor: preset.appearance.titleColor }}/><i style={{ backgroundColor: preset.appearance.labelColor }}/></span></span><span className="preset-name">{preset.name}</span><span className="preset-description">{preset.description}</span>
      </button>)}</div></section>
      <section className="appearance-section"><h3>节点</h3>{colorFields.slice(2, 5).map(([key, label]) => colorControl(key, label))}<label className="appearance-select-row">节点形状<select value={draft.nodeShape} disabled={busy} onChange={event => setValue('nodeShape', event.target.value as Appearance['nodeShape'])}><option value="rounded">圆角</option><option value="square">方角</option></select></label></section>
      <section className="appearance-section"><h3>连线</h3>{colorControl('edgeColor', '连线颜色')}<label className="appearance-select-row">线路形状<select value={draft.edgeType} disabled={busy} onChange={event => setValue('edgeType', event.target.value as Appearance['edgeType'])}><option value="bezier">曲线</option><option value="straight">直线</option><option value="step">折线</option><option value="smoothstep">圆角折线</option></select></label><label className="appearance-select-row">线条样式<select value={draft.edgePattern} disabled={busy} onChange={event => setValue('edgePattern', event.target.value as Appearance['edgePattern'])}><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label><label className="appearance-range-label" htmlFor="appearance-edge-width"><span>线条粗细</span><output>{draft.edgeWidth} px</output></label><input id="appearance-edge-width" className="appearance-range" type="range" min="1" max="5" step="0.5" value={draft.edgeWidth} disabled={busy} onChange={event => setValue('edgeWidth', Number(event.target.value))}/></section>
      <section className="appearance-section"><h3>文字颜色</h3>{colorFields.slice(6).map(([key, label]) => colorControl(key, label))}</section>
      <section className="appearance-section"><div className="appearance-toggle-row"><div><h3>拖动时磁吸</h3><p>吸附网格，以及邻近节点的边缘与中心。</p></div><input type="checkbox" role="switch" aria-label="启用拖动磁吸" checked={draft.snapEnabled} disabled={busy} onChange={event => setValue('snapEnabled', event.target.checked)}/></div><label className="appearance-range-label" htmlFor="appearance-grid-size"><span>网格间距</span><output>{draft.gridSize} px</output></label><input id="appearance-grid-size" className="appearance-range" type="range" min="8" max="80" step="1" value={draft.gridSize} disabled={busy} onChange={event => setValue('gridSize', Number(event.target.value))}/><p className="appearance-helper">靠近节点时显示对齐辅助线。设置变化不会重新排列已有节点。</p></section>
      <button className="text-button appearance-default" disabled={busy} onClick={() => update({ ...DEFAULT_APPEARANCE })}>恢复默认外观</button>
    </div>
    <div className="appearance-save-area">{invalid && <p className="appearance-error" role="alert">{invalidColors.length ? '颜色请填写完整的 HEX，例如 #26685B。' : '请检查线宽和网格间距范围。'}</p>}{saveError && <p className="appearance-error" role="alert">保存失败：{saveError} 草稿已保留。</p>}{savedMessage && <p className="appearance-saved" role="status">{savedMessage}</p>}<div className="appearance-save-buttons"><button className="button" disabled={busy} onClick={onCancel}>取消</button><button className="button primary" disabled={busy || invalid || !dirty} onClick={() => void save()}>{busy ? '正在保存…' : '保存外观'}</button></div></div>
  </aside>;
}
