import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './ContextMenu.css';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  reason?: string;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  x: number;
  y: number;
  title: string;
  items: ContextMenuItem[];
  onClose: () => void;
}

/** A display-only menu. The caller remains responsible for action permissions. */
export function ContextMenu({ x, y, title, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(true);
  const closing = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: 0, top: 0, ready: false });

  const enabledItems = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || []);
  const close = (shouldRestore = true) => {
    if (closing.current) return;
    closing.current = true;
    restoreFocus.current = shouldRestore;
    onCloseRef.current();
  };

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const active = document.activeElement;
    previousFocus.current = active instanceof HTMLElement && !menu?.contains(active) ? active : null;

    const outsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) close(false);
    };
    const outsideScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      close(false);
    };
    const windowBlur = () => close(false);
    const windowResize = () => close(true);
    const keyboard = (event: KeyboardEvent) => {
      if (closing.current) return;
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!menuRef.current?.contains(document.activeElement)) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const options = enabledItems();
      if (!options.length) { menuRef.current.focus({ preventScroll: true }); return; }
      const current = options.findIndex(option => option === document.activeElement);
      let index = 0;
      if (event.key === 'End') index = options.length - 1;
      else if (event.key === 'ArrowDown') index = current < 0 ? 0 : (current + 1) % options.length;
      else if (event.key === 'ArrowUp') index = current < 0 ? options.length - 1 : (current - 1 + options.length) % options.length;
      options[index].focus({ preventScroll: true });
      options[index].scrollIntoView({ block: 'nearest' });
    };

    document.addEventListener('pointerdown', outsidePointer, true);
    document.addEventListener('scroll', outsideScroll, true);
    document.addEventListener('wheel', outsideScroll, { capture: true, passive: true });
    document.addEventListener('keydown', keyboard, true);
    window.addEventListener('resize', windowResize);
    window.addEventListener('blur', windowBlur);
    window.visualViewport?.addEventListener('resize', windowResize);
    return () => {
      document.removeEventListener('pointerdown', outsidePointer, true);
      document.removeEventListener('scroll', outsideScroll, true);
      document.removeEventListener('wheel', outsideScroll, true);
      document.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('resize', windowResize);
      window.removeEventListener('blur', windowBlur);
      window.visualViewport?.removeEventListener('resize', windowResize);
      if (!restoreFocus.current) return;
      // A newly focused modal or an outside click takes precedence over restoration.
      queueMicrotask(() => {
        const current = document.activeElement;
        const original = previousFocus.current;
        if (document.hasFocus() && original?.isConnected && (current === document.body || current === menu || !!menu?.contains(current))) {
          original.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  useLayoutEffect(() => {
    closing.current = false;
    restoreFocus.current = true;
    if (!position.ready) return;
    const options = enabledItems();
    (options[0] || menuRef.current)?.focus({ preventScroll: true });
  }, [x, y, title, position.ready]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const fit = () => {
      const gap = 8;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const rect = menu.getBoundingClientRect();
      const left = Math.max(gap, Math.min(Number.isFinite(x) ? x : gap, width - rect.width - gap));
      const top = Math.max(gap, Math.min(Number.isFinite(y) ? y : gap, height - rect.height - gap));
      setPosition(previous => previous.ready && previous.left === left && previous.top === top ? previous : { left, top, ready: true });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [x, y, title, items]);

  return createPortal(
    <div ref={menuRef} className="desk-context-menu" role="menu" aria-label={title} tabIndex={-1}
      style={{ left: position.left, top: position.top, visibility: position.ready ? 'visible' : 'hidden' }}
      onContextMenu={event => event.preventDefault()}>
      <div className="desk-context-menu-title" role="presentation">{title}</div>
      <div className="desk-context-menu-items" role="presentation">
        {items.map(item => <React.Fragment key={item.id}>
          {item.separatorBefore && <div className="desk-context-menu-separator" role="separator"/>}
          <button type="button" className="desk-context-menu-item" role="menuitem" tabIndex={-1}
            disabled={item.disabled} aria-disabled={item.disabled || undefined} title={item.reason}
            onClick={() => { if (!item.disabled && !closing.current) { close(true); item.onSelect(); } }}>
            {item.icon && <span className="desk-context-menu-icon" aria-hidden="true">{item.icon}</span>}
            <span className="desk-context-menu-copy"><span className="desk-context-menu-label">{item.label}</span>{item.disabled && item.reason && <span className="desk-context-menu-reason">{item.reason}</span>}</span>
          </button>
        </React.Fragment>)}
      </div>
    </div>, document.body,
  );
}
