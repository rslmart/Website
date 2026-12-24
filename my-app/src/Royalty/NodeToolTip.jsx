// NodeToolTip.js
import React from 'react';
import './RoyalTreeStyle.css'
import { formatDate } from './formatDate';
import { isQid } from './treeLink';

// Reading order. The name is the heading, so `label` is not a row.
const FIELD_ORDER = [
    'description',
    'date of birth',
    'date of death',
    'place of birth',
    'place of death',
    'place of burial',
    'family',
    'noble title',
    'position held',
    'country of citizenship',
    'religion or worldview',
    'cause of death',
];

const formatKey = (key) => {
    return key
        .replace(/_/g, ' ')
        .replace(/([A-Z])/g, ' $1')
        .replace(/^./, str => str.toUpperCase());
};

const formatPosition = (position) => {
    if (!position || typeof position !== 'object') return '';
    const title = position.of || position.label || '';
    const start = position["start time"] ? formatDate(position["start time"]) : '';
    const end = position["end time"] ? formatDate(position["end time"]) : '';
    const cause = position["end cause"] ? `, ${position["end cause"]}` : '';
    const dates = [start, end].filter(d => d && d !== '?').join(' - ');
    if (!title && !dates) return '';
    return `${title}${dates ? ` (${dates}${cause})` : ''}`;
};

const uniqueParts = (parts) => {
    const seen = new Set();
    const out = [];
    parts.forEach((part) => {
        const text = String(part ?? '').trim();
        if (!text || text === '?' || seen.has(text)) return;
        seen.add(text);
        out.push(text);
    });
    return out.join(', ');
};

const formatValue = (key, value) => {
    if (key === 'position held' || key === 'noble title') {
        if (Array.isArray(value)) {
            const seen = new Set();
            const parts = [];
            value.forEach((position) => {
                const text = formatPosition(position);
                if (!text || seen.has(text)) return;
                seen.add(text);
                parts.push(text);
            });
            return parts.join('; ');
        }
        if (typeof value === 'object' && value !== null) {
            return formatPosition(value);
        }
    }

    if (key === 'date of birth' || key === 'date of death') {
        return formatDate(value);
    }

    if (Array.isArray(value)) {
        return uniqueParts(value.map((item) => (
            item && typeof item === 'object' ? formatValue(key, item) : item
        )));
    }

    if (typeof value === 'object' && value !== null) {
        return Object.entries(value)
            .map(([k, v]) => `${formatKey(k)}: ${v}`)
            .filter((part) => part && !part.endsWith(': '))
            .join(', ');
    }

    return value == null ? '' : String(value);
};

const isBlank = (value) => {
    if (value == null || value === '') return true;
    if (Array.isArray(value)) return value.length === 0 || value.every(isBlank);
    return false;
};

export function tooltipRows(data) {
    if (!data) return [];
    const title = String(data.label || '').split('\n')[0].trim().toLowerCase();
    const rows = [];
    const seen = new Set();
    FIELD_ORDER.forEach((key) => {
        if (key === 'date of birth' && data.birthImputed) {
            const mark = String(data.birthImputed).trim();
            const recorded = String(formatValue(key, data[key]) ?? '').trim();
            const text = recorded && recorded !== '?' && recorded !== 'N/A' && recorded !== mark
                ? `${mark} (${recorded})`
                : mark;
            if (text && text !== '?') {
                rows.push({ key, label: formatKey(key), value: text });
            }
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(data, key)) return;
        const raw = data[key];
        if (isBlank(raw)) return;
        const text = String(formatValue(key, raw) ?? '').trim();
        if (!text || text === '?' || text === 'N/A') return;
        if (title && text.toLowerCase() === title) return;
        const signature = `${formatKey(key)}: ${text}`;
        if (seen.has(signature)) return;
        seen.add(signature);
        rows.push({ key, label: formatKey(key), value: text });
    });
    return rows;
}

// Everyone with a Q-id has a Wikidata page. Monarchs of the loaded trees
// nearly always have an English Wikipedia article, which Wikidata's redirect
// finds from the id; other people often have none, so they get Wikidata only.
export function sourceLinks(data) {
    if (!data || data.type === 'marriage' || !isQid(data.id)) return [];
    const links = [{ name: 'Wikidata', href: `https://www.wikidata.org/wiki/${data.id}` }];
    if (data.monarch) {
        links.push({ name: 'Wikipedia', href: `https://www.wikidata.org/wiki/Special:GoToLinkedPage/enwiki/${data.id}` });
    }
    return links;
}

// Copies the address, which already names the trees and this person. A
// browser without clipboard access says so instead of throwing.
function CopyLinkButton() {
    const [status, setStatus] = React.useState('');
    const copy = () => {
        let copying;
        try {
            copying = navigator.clipboard.writeText(window.location.href);
        } catch (error) {
            copying = Promise.reject(error);
        }
        Promise.resolve(copying).then(() => setStatus('Link copied'), () => setStatus('Could not copy'));
    };
    return (
        <>
            <button type="button" className="royal-tree-source-link" onClick={copy}>Copy link</button>
            <span role="status" className="royal-tree-copy-status">{status}</span>
        </>
    );
}

const NodeToolTip = ({ data, onFocus, pinned = false }) => {
    if (!data) return null;

    const title = String(data.label || '').split('\n')[0];
    const showFocus = typeof onFocus === 'function' && data.id && data.type !== 'marriage';
    const rows = tooltipRows(data);
    const links = sourceLinks(data);

    return (
        <div>
            {showFocus && (
                <button
                    type="button"
                    className="royal-tree-focus-enter"
                    onClick={() => onFocus(data.id)}
                    aria-label={`Focus on ${title}`}
                >
                    Focus
                </button>
            )}
            <div style={{
                fontWeight: 'bold',
                marginBottom: '8px',
                color: 'var(--color-text)'
            }}>
                {title}
            </div>

            {/* Above the record, which can be long enough to scroll. */}
            {(links.length > 0 || (pinned && isQid(data.id))) && (
                <div className="royal-tree-source-links">
                    {links.map((link) => (
                        <a
                            key={link.name}
                            className="royal-tree-source-link"
                            href={link.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${title} on ${link.name} (opens in a new tab)`}
                        >
                            {link.name}
                        </a>
                    ))}
                    {pinned && isQid(data.id) && <CopyLinkButton key={data.id} />}
                </div>
            )}

            {rows.map((row) => (
                <div key={row.key} style={{
                    margin: '4px 0',
                    lineHeight: '1.4'
                }}>
                    <span style={{ fontWeight: '500', color: 'var(--color-text-muted)' }}>
                      {row.label}:
                    </span>
                    <span style={{ marginLeft: '8px', color: 'var(--color-text)' }}>
                      {row.value}
                    </span>
                </div>
            ))}
        </div>
    );
};

export default NodeToolTip;
