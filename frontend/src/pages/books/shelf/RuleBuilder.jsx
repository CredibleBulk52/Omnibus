import React, { useEffect, useId, useRef, useState } from 'react';
import { getJson, coverUrl } from '../booksApi';

// ─── The rules of a shelf that fills itself (2026-12-01, stage 3; user: "a shelf creation from rules like the automatic
// comic box") ───
// Match all (or any) of the rules, and of groups of rules one level down. Fields: core book facts and the reader's own
// state (unread, started, finished: each reader sees their own matches). A live count and the first covers show what
// the rules catch, in the library being browsed. The server tidies and checks them again (backend/books/shelfRules.js).
export const FIELD_LABELS = { title: 'Title', author: 'Author', series: 'Series', genre: 'Genre', tag: 'Tag', publisher: 'Publisher', line: 'Publisher\'s line',
  year: 'Year published', kind: 'Fiction or nonfiction', status: 'My reading' };
const OPS = { is: 'is', is_not: 'is not', contains: 'contains', starts_with: 'starts with', after: 'after', before: 'before', between: 'between' };
const VALUE_LABELS = { fiction: 'Fiction', nonfiction: 'Nonfiction', unread: 'Not started', reading: 'Started', finished: 'Finished' };
export const SORT_LABELS = { author: 'By author (series together, in order)', title: 'By title', added: 'Newest in the library first', year: 'By year published' };
const FIELDS = {
  title: ['contains', 'starts_with', 'is'], author: ['is', 'contains', 'is_not'], series: ['is', 'contains', 'is_not'], genre: ['is', 'is_not'],
  tag: ['is', 'is_not'], publisher: ['is', 'contains', 'is_not'], line: ['is', 'contains'], year: ['is', 'after', 'before', 'between'],
  kind: ['is'], status: ['is', 'is_not'],
};
const CHOICES = { kind: ['fiction', 'nonfiction'], status: ['unread', 'reading', 'finished'] };
let seq = 0;
const key = () => `r${++seq}`;
export const blankRule = (field = 'genre') => ({ _k: key(), field, operator: FIELDS[field][0], value: '' });
export const blankRules = () => ({ op: 'and', rules: [blankRule()] });
// Rules from the server get keys for the list.
export const withKeys = g => ({ op: g?.op === 'or' ? 'or' : 'and', rules: (g?.rules || []).map(r => (r.rules ? withKeys(r) : { ...r })).map(r => ({ ...r, _k: key() })) });
const stripKeys = g => ({ op: g.op, rules: g.rules.map(({ _k, ...r }) => (r.rules ? stripKeys(r) : r)) });
export const rulesForServer = stripKeys;
export const hasValue = g => g.rules.some(r => (r.rules ? hasValue(r) : String(r.value || '').trim() !== ''));

function RuleRow({ rule, options, onChange, onRemove, canRemove }) {
  const listId = useId();
  const ops = FIELDS[rule.field] || ['is'];
  const values = options?.[rule.field] || [];
  const set = patch => onChange({ ...rule, ...patch });
  return (
    <div className="bks-rule" role="group" aria-label={`Rule: ${FIELD_LABELS[rule.field]}`}>
      <select aria-label="Field" value={rule.field} onChange={e => set({ field: e.target.value, operator: FIELDS[e.target.value][0], value: '', value2: '' })}>
        {Object.keys(FIELDS).map(f => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}
      </select>
      {ops.length > 1 ? <select aria-label="How" value={rule.operator} onChange={e => set({ operator: e.target.value })}>
        {ops.map(o => <option key={o} value={o}>{OPS[o]}</option>)}
      </select> : <span className="bks-rule-op">{OPS[ops[0]]}</span>}
      {CHOICES[rule.field] ? <select aria-label="Value" value={rule.value} onChange={e => set({ value: e.target.value })}>
        <option value="">Choose…</option>{CHOICES[rule.field].map(v => <option key={v} value={v}>{VALUE_LABELS[v]}</option>)}
      </select>
        : rule.field === 'year' ? <span className="bks-rule-years">
          <input type="number" inputMode="numeric" aria-label="Year" placeholder="Year" value={rule.value} onChange={e => set({ value: e.target.value })} min="1000" max="2999" />
          {rule.operator === 'between' && <><span>and</span><input type="number" inputMode="numeric" aria-label="Second year" placeholder="Year" value={rule.value2 || ''} onChange={e => set({ value2: e.target.value })} min="1000" max="2999" /></>}
        </span>
        : <>
          <input aria-label="Value" value={rule.value} onChange={e => set({ value: e.target.value })} list={values.length ? listId : undefined} placeholder={rule.field === 'title' ? 'Words in the title' : 'Type or choose'} />
          {values.length > 0 && <datalist id={listId}>{values.map(v => <option key={v} value={v} />)}</datalist>}
        </>}
      {canRemove && <button type="button" className="bks-iconbtn" aria-label="Remove this rule" onClick={onRemove}>×</button>}
    </div>
  );
}

function Group({ group, options, onChange, top = false, onRemove }) {
  const setRule = (i, r) => onChange({ ...group, rules: group.rules.map((x, j) => (j === i ? r : x)) });
  const remove = i => onChange({ ...group, rules: group.rules.filter((_, j) => j !== i) });
  return (
    <div className={top ? 'bks-rules' : 'bks-rules bks-rules-inner'}>
      <div className="bks-rules-head">
        <span>{top ? 'Books that match' : 'A group: books that match'}</span>
        <select aria-label={top ? 'Match all or any' : 'This group matches all or any'} value={group.op} onChange={e => onChange({ ...group, op: e.target.value })}>
          <option value="and">all</option><option value="or">any</option>
        </select>
        <span>of these:</span>
        {!top && <button type="button" className="bks-linkbtn" onClick={onRemove}>Remove the group</button>}
      </div>
      {group.rules.map((r, i) => (r.rules
        ? <Group key={r._k} group={r} options={options} onChange={g => setRule(i, g)} onRemove={() => remove(i)} />
        : <RuleRow key={r._k} rule={r} options={options} onChange={x => setRule(i, x)} onRemove={() => remove(i)} canRemove={group.rules.length > 1 || !top} />))}
      <div className="bks-rules-add">
        <button type="button" className="bks-linkbtn" onClick={() => onChange({ ...group, rules: [...group.rules, blankRule()] })}>＋ Rule</button>
        {top && <button type="button" className="bks-linkbtn" onClick={() => onChange({ ...group, rules: [...group.rules, { _k: key(), op: 'or', rules: [blankRule('tag'), blankRule('tag')] }] })}>＋ Group of rules</button>}
      </div>
    </div>
  );
}

export default function RuleBuilder({ rules, onChange, sort, onSort }) {
  const [options, setOptions] = useState(null);
  const [preview, setPreview] = useState(null);
  const timer = useRef(null);
  useEffect(() => { getJson('/api/bookshelf/rules/options').then(d => setOptions(d.values), () => setOptions({})); }, []);
  useEffect(() => {
    clearTimeout(timer.current);
    if (!hasValue(rules)) { setPreview(null); return undefined; }
    timer.current = setTimeout(() => {
      getJson('/api/bookshelf/rules/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: stripKeys(rules), sort }) })
        .then(setPreview, () => setPreview(null));
    }, 350);
    return () => clearTimeout(timer.current);
  }, [rules, sort]);
  return (
    <div className="bks-rule-builder">
      <Group group={rules} options={options} onChange={onChange} top />
      <label className="bks-field bks-rule-sort"><span>Order</span>
        <select value={sort} onChange={e => onSort(e.target.value)}>{Object.entries(SORT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      </label>
      <div className="bks-rule-preview" role="status" aria-live="polite">
        {!hasValue(rules) ? <span className="bks-muted">Give a rule a value to see what it catches.</span>
          : !preview ? <span className="bks-muted">Looking…</span>
          : <>
            <strong>{preview.count === 1 ? '1 book matches' : `${preview.count} books match`}</strong>
            {preview.books.length > 0 && <span className="bks-rule-covers" aria-hidden="true">
              {preview.books.slice(0, 10).map(b => (b.hasCover ? <img key={b.id} src={coverUrl(b.id)} alt="" loading="lazy" title={b.title} /> : <span key={b.id} className="bks-rule-cover-none" title={b.title}>{b.title}</span>))}
            </span>}
          </>}
      </div>
    </div>
  );
}
