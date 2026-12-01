import { useState } from 'react';
import { Seg } from './ui';

export type SortBy = 'date' | 'category';

/** A view choice remembered on this device (like the menu setup), e.g. how a list is sorted. */
export function useViewPref<T extends string | boolean>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`pfm.view.${key}`);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  const set = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(`pfm.view.${key}`, JSON.stringify(x));
    } catch {
      /* private mode or storage full: the choice just isn't remembered */
    }
  };
  return [v, set];
}

/** Sort by date or by category (and by date inside it), and a toggle to show only what is still open or overdue. */
export function ListTools({ sort, onSort, openOnly, onOpenOnly, openCount, overdueCount, shown, total, noun }: { sort: SortBy; onSort: (s: SortBy) => void; openOnly: boolean; onOpenOnly: (v: boolean) => void; openCount: number; overdueCount: number; shown: number; total: number; noun: string }) {
  return (
    <div className="list-tools">
      <span className="list-tools-label">Sort</span>
      <Seg
        ariaLabel="Sort"
        value={sort}
        onChange={onSort}
        options={[
          ['date', 'By date'],
          ['category', 'By category']
        ]}
      />
      <label className={openOnly ? 'list-toggle on' : 'list-toggle'}>
        <input type="checkbox" checked={openOnly} onChange={(e) => onOpenOnly(e.target.checked)} />
        Open &amp; overdue only
        <span className="list-toggle-count">
          {openCount}
          {overdueCount ? <b> · {overdueCount} overdue</b> : null}
        </span>
      </label>
      <span className="spacer" />
      <span className="small muted">
        {shown === total ? `${total} ${noun}${total === 1 ? '' : 's'}` : `${shown} of ${total} ${noun}s shown`}
      </span>
    </div>
  );
}
