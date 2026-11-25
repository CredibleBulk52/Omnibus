import React from 'react';
import { Link } from 'react-router-dom';

// Books side building blocks (2026-11-25): the Books shell has its own look (night reading room;
// claude/BOOKS_DESIGN.md), so it does not use the comics banner, back button or spinner.

export function BkTitle({ title, eyebrow, note, children }) {
  return (
    <div className="bks-titlebar">
      <div>
        {eyebrow && <p className="bks-eyebrow">{eyebrow}</p>}
        <h1 className="bks-title">{title}</h1>
        {note && <p className="bks-note">{note}</p>}
      </div>
      {children && <div className="bks-titlebar-actions">{children}</div>}
    </div>
  );
}

export function BkBack({ to, label }) {
  return <Link className="bks-back" to={to}><span aria-hidden="true">←</span> {label}</Link>;
}

export function BkLoading({ label = 'Loading…' }) {
  return <div className="bks-state" role="status"><span className="bks-spinner" aria-hidden="true" />{label}</div>;
}

export function BkError({ children, onRetry }) {
  return (
    <div className="bks-state bks-state-error" role="alert">
      <span>{children}</span>
      {onRetry && <button type="button" className="bks-btn" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function BkEmpty({ title, children }) {
  return <div className="bks-state bks-state-empty"><strong>{title}</strong>{children && <span>{children}</span>}</div>;
}
