import DeleteCatalogAction from './DeleteCatalogAction';
import SaveGroupOffline from './SaveGroupOffline';
import React, { useState } from 'react';
import { useReadingTheme } from './ReadingTheme';
import ManageMenu from './ManageMenu';
import ClubNominateComic from './ClubNominateComic';
import { ExportMenuItem } from './CuratedTransfer';
import '../readingOrderActions.css';

// Timeline event and Top Shelf run pages: + Add to a box (and ⚑ Report for readers);
// for admins the editor sits behind Manage ⌄, as on reading orders and comic boxes (2026-11-04).
// offline (2026-12-06): { issues, what } saves the issues the library has on this device (SaveGroupOffline.jsx).
export default function ReadingOrderActions({ name, bookId, onAdd, onEdit, onReport, deletion, exportItem, club = null, offline = null }) {
  const theme = useReadingTheme({ name }, bookId);
  const [open, setOpen] = useState(false);
  return <>
    <div className="order-utility-actions" style={theme.style}>
      <button className="order-list-button" onClick={onAdd}>+ Add to a box</button>
      {club && <ClubNominateComic kind={club.kind} id={club.id} title={club.title} />}
      {onReport && <button className="order-editor-button order-report-button" onClick={onReport} title="Tell the admin about a wrong order or a wrong or missing issue"><span aria-hidden="true">⚑ </span>Report</button>}
    </div>
    {/* Manage ⌄ for everyone (2026-12-06): Save offline; the editor and the rest for admins. */}
    {(onEdit || offline) && <ManageMenu id="order-manage-menu" open={open} setOpen={setOpen}>
      {offline && <SaveGroupOffline className="btn btn-ghost" issues={offline.issues} what={offline.what} group={offline.group} />}
      {onEdit && <button onClick={() => { setOpen(false); onEdit(); }}>✎ Open Editor</button>}
      {onEdit && exportItem && <ExportMenuItem {...exportItem} onDone={() => setOpen(false)} />}
      {onEdit && deletion && <DeleteCatalogAction {...deletion} />}
    </ManageMenu>}
  </>;
}
