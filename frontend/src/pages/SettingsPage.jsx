// Imports in the old order, so the stylesheets that come with them load in the same order as before the split.
import '../components/MissingCatalogStatus';
import '../components/EbookDownloadConnections';
import '../components/BrandingSettings';
import '../components/Confirm';
import '../comicSettings.css';
import { Navigate, Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import '../components/FolderPicker';
import React from 'react';
import '../App';
import AssistantSettings from './AssistantSettings';
import AiModelsSettings from './AiModelsSettings';
import CvUsagePanel from './CvUsagePanel';
import BackupsSection from './BackupsSection';
import StorageSection from './StorageSection';
import AdminGroup, { useOpenGroups, AdminGroupStyles } from '../components/AdminGroup';
import '../components/UserAccessFields';
import { AccessControlSection } from './settings/AccessControlSection';
import { ConnectionsSection } from './settings/ConnectionsSection';
import { LogsSection } from './settings/LogsSection';
import { OIDCSection } from './settings/OIDCSection';
import { RestartSection } from './settings/SystemSections';
import { UsersSection } from './settings/UsersSection';
// The Settings page (2026-10-16); its sections live in ./settings (split 2026-12 clean-up). The sections are re-exported
// here for the Library page, Books › Library care and the tests.
export { UsersSection } from './settings/UsersSection';
export { LibrariesSection } from './settings/LibrariesSection';
export { ConnectionsSection } from './settings/ConnectionsSection';
export { OIDCSection } from './settings/OIDCSection';
export { PostProcessingSection, namingExample } from './settings/PostProcessingSection';
export { LogsSection } from './settings/LogsSection';
export { PublisherSection } from './settings/PublisherSection';
export { WeeklySection } from './settings/WeeklySection';
export { AccessControlSection } from './settings/AccessControlSection';
export { InventoryDownloadBtn, RestartSection } from './settings/SystemSections';

// ─── SettingsPage ─────────────────────────────────────────────────
// Set-once configuration in four groups that open in place (2026-10-16
// reorganization, claude/ADMIN_REORG.md). Library work moved to the Library
// page; appearance moved to the account menu. Old ?tab= links still land.
const OLD_TABS = { ai: 'ai', assistant: 'ai', users: 'people', logs: 'system', backups: 'backups' };
const MOVED_TABS = {
  publishers: '/library?group=publishers',
  'no-metadata': '/library?group=series',
  'no-cv-id': '/library?group=metadata&view=unidentified',
};

export default function SettingsPage() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  // Every group starts closed so all of them are visible at once (user,
  // 2026-10-16); an old ?tab= link opens its group.
  const [open, toggle] = useOpenGroups(OLD_TABS[tab] ? [OLD_TABS[tab]] : []);
  if (tab && MOVED_TABS[tab]) return <Navigate to={MOVED_TABS[tab]} replace />;
  const group = (id, title, sub, children) => (
    <AdminGroup id={id} title={title} sub={sub} open={open.has(id)} onToggle={toggle}>{children}</AdminGroup>
  );
  return (
    <div className="settings-page comic-settings">
      <PageHeader title="SETTINGS" borderSeed={0}>
        <span className="settings-admin-label">Administration</span>
      </PageHeader>
      <div className="settings-page-body admin-groups">
        <p className="admin-groups-note">
          Manage folders, scans and metadata in <Link to="/library">Library</Link>.
        </p>
        {group(
          'folders',
          'Folders',
          'The folders on your drive for comics, downloads, books and audiobooks (no .env needed)',
          <StorageSection />
        )}
        {group(
          'connections',
          'Connections',
          'Metadata and download services · connection tests · Comic Vine usage',
          <>
            <ConnectionsSection compact />
            <CvUsagePanel />
          </>
        )}
        {group(
          'ai',
          'AI & Comic Book Guy',
          'Provider keys, model choices, assistant behaviour and usage',
          <AiModelsSettings compact>
            <details className="ai-disclosure">
              <summary>
                <strong>Comic Book Guy</strong>
                <span>Assistant, limits, avatar &amp; usage</span>
              </summary>
              <AssistantSettings compact />
            </details>
          </AiModelsSettings>
        )}
        {group(
          'people',
          'People',
          'Users, access control and single sign-on',
          <>
            <UsersSection />
            <AccessControlSection />
            <OIDCSection />
          </>
        )}
        {group('backups', 'Backups', 'Nightly database backups, a second copy, restore · API key encryption', <BackupsSection />)}
        {group(
          'system',
          'System',
          'Restart and live logs',
          <>
            <RestartSection />
            <LogsSection />
          </>
        )}
      </div>
      <SettingsStyles />
    </div>
  );
}

// Section styles, shared with the Library page.
export function SettingsStyles() {
  return (
    <>
      <AdminGroupStyles />
      <style>{`
        .settings-page {
          padding: 0;
        }
        .settings-page-header {
          padding: 32px 40px 24px;
          border-bottom: 1px solid var(--border-subtle);
        }
        .settings-page-title {
          font-family: 'Boogaloo', cursive;
          font-size: 1.9rem;
          font-weight: 900;
          color: var(--text-primary);
          margin-bottom: 4px;
        }
        .settings-page-sub {
          color: var(--text-muted);
          font-size: 0.9rem;
        }
        .settings-page-body {
          max-width: 860px;
          padding: 0 40px 60px;
        }

        /* Section */
        .settings-section {
          padding: 32px 0;
          border-bottom: 1px solid var(--border-subtle);
        }
        .settings-section-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 20px;
          margin-bottom: 22px;
        }
        .settings-section-title {
          font-family: 'Boogaloo', cursive;
          font-size: 1.15rem;
          font-weight: 700;
          color: var(--color-accent);
          margin-bottom: 4px;
        }
        .settings-section-sub {
          font-size: 0.85rem;
          color: var(--text-muted);
          line-height: 1.5;
          max-width: 480px;
        }

        /* Two-col card grid */
        .settings-two-col {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 16px;
        }
        /* Connections, grouped by kind (2026-12-05): two columns, each card at its own height (comics left, books right; the two download clients side by side). */
        .conn-group-title { margin: 22px 0 10px; font-size: 12px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--text-muted); }
        .conn-group { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
        .conn-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
        @media (max-width: 760px) { .conn-group { grid-template-columns: 1fr; } }
        .conn-cat { display: grid; grid-template-columns: 96px 1fr; gap: 10px; align-items: center; margin: 6px 0; font-size: 13px; }
        .conn-test { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 8px; }
        .conn-test-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .conn-test-line > span:first-child { min-width: 80px; font-size: 12px; color: var(--text-muted); }
        @media (max-width: 680px) {
          .settings-two-col { grid-template-columns: 1fr; }
        }
        .settings-card {
          background: var(--bg-card);
          border: 1px solid var(--border-subtle);
          border-radius: 8px;
          padding: 18px 20px;
        }
        .settings-card-title {
          font-family: 'Courier Prime', monospace;
          font-size: 0.7rem;
          letter-spacing: 0.12em;
          text-transform: uppercase;
          color: var(--color-primary);
          margin-bottom: 16px;
        }

        /* Form helpers */
        .form-hint {
          font-size: 0.76rem;
          color: var(--text-muted);
          margin-top: 4px;
          line-height: 1.4;
        }

        /* Scan progress */
        .scan-progress {
          background: var(--bg-card);
          border: 1px solid var(--border-subtle);
          border-radius: 6px;
          padding: 14px 16px;
          margin-bottom: 16px;
        }
        .scan-progress-meta {
          display: flex;
          justify-content: space-between;
          margin-bottom: 8px;
        }
        .scan-progress-label {
          font-family: 'Courier Prime', monospace;
          font-size: 0.78rem;
          color: var(--text-secondary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 80%;
        }
        .scan-progress-pct {
          font-family: 'Courier Prime', monospace;
          font-size: 0.78rem;
          color: var(--color-primary);
          flex-shrink: 0;
        }
        .scan-track {
          height: 3px;
          background: var(--bg-elevated);
          border-radius: 2px;
          overflow: hidden;
        }
        .scan-fill {
          height: 100%;
          background: linear-gradient(90deg, var(--color-primary), var(--color-accent));
          border-radius: 2px;
          transition: width 0.4s ease;
        }
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }

        /* Add library form */
        .add-library-form {
          background: var(--bg-card);
          border: 1px solid var(--border-active);
          border-radius: 8px;
          padding: 20px;
          margin-bottom: 16px;
          animation: slideUp 180ms var(--ease);
        }

        /* Library list */
        .library-list {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .library-row {
          display: flex;
          align-items: center;
          gap: 14px;
          background: var(--bg-card);
          border: 1px solid var(--border-subtle);
          border-radius: 8px;
          padding: 14px 16px;
          transition: border-color 0.2s;
        }
        .library-row--scanning {
          border-color: color-mix(in srgb, var(--td-yellow) 35%, transparent);
          box-shadow: 0 0 0 1px color-mix(in srgb, var(--td-yellow) 8%, transparent);
        }
        .library-color-dot {
          width: 10px;
          height: 10px;
          border-radius: 50%;
          flex-shrink: 0;
          box-shadow: 0 0 6px currentColor;
        }
        .library-info {
          flex: 1;
          min-width: 0;
        }
        .library-name {
          font-size: 0.95rem;
          font-weight: 600;
          color: var(--text-primary);
          margin-bottom: 3px;
        }
        .library-path {
          font-family: 'Courier Prime', monospace;
          font-size: 0.75rem;
          color: var(--text-muted);
          display: block;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .library-meta {
          display: flex;
          align-items: center;
          gap: 10px;
          flex-shrink: 0;
        }
        .library-count {
          font-size: 0.82rem;
          color: var(--text-muted);
          white-space: nowrap;
        }
      `}</style>
    </>
  );
}
