// One-step setup for common AI clients. Links only prefill the client's own
// form; the person confirms there and signs in to Typeroll. ChatGPT cannot be
// prefilled, so its link copies the address and opens ChatGPT's Plugins page.

import { useState } from 'react';
import type { McpClientLinks } from '@typeroll/shared';
import { orgTranslator, rich, type Labels, type OrgTranslator } from './org-i18n';

interface Props { endpoint: string; links: McpClientLinks; labels?: Labels }

function Command({ label, command, t }: { label: string; command: string; t: OrgTranslator }) {
  const [copied, setCopied] = useState(false);
  return <div className="stack" style={{ gap: '.25rem' }}>
    <span className="text-sm">{label}</span>
    <div style={{ display: 'flex', gap: '.5rem', alignItems: 'flex-start' }}>
      <code style={{ overflowWrap: 'anywhere', flex: 1 }}>{command}</code>
      <button type="button" className="btn btn--ghost" aria-label={t('org.connections.copy_command', { client: label })}
        onClick={async () => { try { await navigator.clipboard.writeText(command); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } }}>
        {copied ? t('org.common.copied') : t('org.common.copy')}
      </button>
    </div>
  </div>;
}

export default function McpConnectLinks({ endpoint, links, labels }: Props) {
  const t = orgTranslator(labels);
  const [copied, setCopied] = useState(false);
  const [chatgptCopied, setChatgptCopied] = useState<boolean | null>(null);
  return <section className="card stack" aria-labelledby="connect-heading">
    <h2 id="connect-heading">{t('org.connections.connect_heading')}</h2>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
      <a className="btn" href={links.claude} target="_blank" rel="noopener noreferrer">{t('org.connections.add_to_claude')}</a>
      <a className="btn btn--ghost" href={links.cursor}>{t('org.connections.add_to_cursor')}</a>
      <a className="btn btn--ghost" href={links.vscode}>{t('org.connections.add_to_vscode')}</a>
      <a className="btn btn--ghost" href={links.chatgpt} target="_blank" rel="noopener noreferrer" aria-describedby="chatgpt-steps"
        onClick={async () => { try { await navigator.clipboard.writeText(endpoint); setChatgptCopied(true); } catch { setChatgptCopied(false); } }}>{t('org.connections.add_to_chatgpt')}</a>
    </div>
    <p className="text-sm muted">{rich(t('org.connections.claude_steps'), { add: <strong>Add</strong>, link: <a href={links.claude_organization} target="_blank" rel="noopener noreferrer">{t('org.connections.claude_organization_link')}</a> })}</p>
    <p id="chatgpt-steps" className="text-sm muted">{rich(t('org.connections.chatgpt_steps'), { custom: <strong>Add custom MCP server</strong>, server_url: <strong>Server URL</strong>, oauth: <strong>OAuth</strong>, create: <strong>Create as a plugin</strong> })}{' '}
      <span role="status">{chatgptCopied === true ? t('org.connections.address_copied') : chatgptCopied === false ? t('org.connections.address_not_copied') : ''}</span>
    </p>
    <Command label="Claude Code" command={links.claude_code} t={t} />
    <Command label="Codex" command={links.codex} t={t} />
    <p className="text-sm muted">{t('org.connections.other_assistants')}{' '}
      <code style={{ overflowWrap: 'anywhere' }}>{endpoint}</code>{' '}
      <button type="button" className="btn btn--ghost" onClick={async () => { try { await navigator.clipboard.writeText(endpoint); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setCopied(false); } }}>{copied ? t('org.common.copied') : t('org.connections.copy_address')}</button>
    </p>
  </section>;
}
