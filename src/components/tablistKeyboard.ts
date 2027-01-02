import type React from 'react';

export function getNextIndexForKey(
  key: string,
  currentIndex: number,
  count: number,
  orientation: 'horizontal' | 'vertical'
): number | null {
  if (count <= 0) return null;
  const prevKey = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  const nextKey = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';

  if (key === nextKey) return (currentIndex + 1) % count;
  if (key === prevKey) return (currentIndex - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function handleTabListKeyDown<T>(
  e: React.KeyboardEvent<HTMLElement>,
  values: readonly T[],
  currentIndex: number,
  onSelect: (value: T) => void
): void {
  const nextIndex = getNextIndexForKey(e.key, currentIndex, values.length, 'horizontal');
  if (nextIndex === null) return;

  e.preventDefault();
  onSelect(values[nextIndex]);

  const tablist = e.currentTarget.closest('[role="tablist"]');
  const tabs = tablist?.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])');
  tabs?.[nextIndex]?.focus();
}

export function handleMenuKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  onClose: () => void
): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    onClose();
    return;
  }

  const menu = e.currentTarget.closest('[role="menu"]');
  if (!menu) return;
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
  if (items.length === 0) return;

  const active = document.activeElement as HTMLElement | null;
  const currentIndex = active ? items.indexOf(active) : -1;
  const baseIndex = currentIndex >= 0 ? currentIndex : 0;
  const nextIndex = getNextIndexForKey(e.key, baseIndex, items.length, 'vertical');
  if (nextIndex === null) return;

  e.preventDefault();
  items[nextIndex]?.focus();
}
