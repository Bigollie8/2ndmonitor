import { useState, type MutableRefObject } from 'react';
import type { CatalogItem } from '../state/catalog';
import type { SpectrumState } from '../state/tauri';
import type { BundleHistory } from '../state/catalogVersions';
import { canLivePreview, PREVIEW_ASPECT } from '../components/previewSource';
import { LivePreview } from '../components/LivePreview';
import { StarRating } from '../components/StarRating';
import { PermissionList } from './PermissionList';
import { InstallButton } from './InstallButton';
import { MediaGallery } from './MediaGallery';
import { ReviewList } from './ReviewList';
import { ReviewForm } from './ReviewForm';
import { FavouriteButton } from './FavouriteButton';
import { CommentsSection } from './CommentsSection';
import { ForumView } from '../community/ForumView';
import { authorLabelOf } from '../state/authorIndex';
import { glyphFor } from './MarketCard';
import { Glyph } from '../components/Icon';

const MONO = '"JetBrains Mono", ui-monospace, monospace';

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div style={{ marginTop: 18 }}>
    <div style={{
      fontSize: 11, fontFamily: MONO, fontWeight: 700, letterSpacing: '0.12em',
      color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 7,
    }}>{title}</div>
    {children}
  </div>
);

const dateOf = (sec: number | null): string =>
  sec == null ? '—' : new Date(sec * 1000).toLocaleDateString();

/** The detail body: one item, everything known about it, and the single
 *  place install happens.
 *
 *  The media gallery arrives in Phase 5 — until then the hero is the existing
 *  single preview, shown large. */
export function MarketDetail({
  item, history, accent, accent2, spectrumRef, appVersion, glyph: tileGlyph,
  busy, settling, disabled, useLabel, signedIn, ratingBusy, onRate, onInstall, onUse, onSetup, onOpenLibrary, onTag,
  onAuthor, onReviewError,
}: {
  item: CatalogItem;
  history: BundleHistory | undefined;
  accent: string;
  accent2: string;
  spectrumRef?: MutableRefObject<SpectrumState>;
  appVersion: string;
  glyph: string | null;
  busy: boolean;
  settling: boolean;
  disabled: boolean;
  useLabel: string | null;
  signedIn: boolean;
  ratingBusy: boolean;
  onRate: (stars: number) => void;
  onInstall: () => void;
  onUse: () => void;
  onSetup: () => void;
  onOpenLibrary: () => void;
  onTag: (tag: string) => void;
  onAuthor: (author: string) => void;
  /** A failed review post is flashed by the shell, unlike a failed fetch. */
  onReviewError: (message: string) => void;
}) {
  const [reviewKey, setReviewKey] = useState(0);
  const authorLabel = authorLabelOf(item);
  const glyph = glyphFor(item, tileGlyph);
  const fallbackContent = (
    <span style={{ fontSize: 56, fontWeight: 700, color: `${accent}cc` }}><Glyph value={glyph} size={62} /></span>
  );
  // Auto-mounted, unlike a card's hover-gated preview: this is ONE sandbox
  // for one item the user deliberately opened, not six speculative ones. The
  // finding-31 rule is about ambient mounting, not about live rendering.
  const live = canLivePreview(item);

  return (
    <div style={{ padding: 18, overflowY: 'auto', flex: 1 }}>
      {/* The live render sits BESIDE the gallery, never in place of it: they
          answer different questions ("what does this do on my machine" vs
          "what did the author intend to show"), and an uninstalled bundle has
          only the gallery. */}
      <MediaGallery item={item} accent={accent} fallback={fallbackContent} />

      {live && (
        <div style={{
          aspectRatio: PREVIEW_ASPECT, borderRadius: 12, overflow: 'hidden', marginTop: 10,
          background: `linear-gradient(135deg, ${accent}22, ${accent}08)`,
          border: `1px solid ${accent}2a`,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <LivePreview
            bundleId={item.id}
            accent={accent}
            accent2={accent2}
            spectrumRef={spectrumRef}
            fallback={fallbackContent}
          />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 14 }}>
        <span style={{ fontSize: 18, fontWeight: 700, color: 'rgba(255,255,255,0.95)' }}>
          {item.name}
        </span>
        <span style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)' }}>
          {item.kind} · v{item.installed ? item.installedVersion : item.availableVersion ?? '—'}
        </span>
      </div>

      {/* Linked only where there is an author to link to: a first-party
          built-in has no publisher, so no link is offered rather than one
          leading to an empty page. */}
      {authorLabel ? (
        <button
          // A claimed handle routes to the real, server-backed creator page;
          // the '@' prefix is what MarketView switches on. Without one we
          // fall back to the derived author page, which is every bundle
          // published before 0.9.0.
          onClick={() => onAuthor(item.authorHandle ? `@${item.authorHandle}` : authorLabel)}
          style={{
            background: 'transparent', border: 'none', padding: 0, marginTop: 3, cursor: 'pointer',
            fontSize: 11, fontFamily: MONO, color: accent, textAlign: 'left',
          }}
        >by {item.authorHandle ? `@${item.authorHandle}` : authorLabel} ›</button>
      ) : item.authorDisplay ? (
        <div style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)', marginTop: 3 }}>
          by {item.authorDisplay}
        </div>
      ) : null}

      {item.summary && (
        <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.72)', marginTop: 10, lineHeight: 1.45 }}>
          {item.summary}
        </div>
      )}

      {item.updateAvailable && item.changelog && (
        <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.55)', marginTop: 10, lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>
          New in v{item.availableVersion}: {item.changelog}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, flexWrap: 'wrap' }}>
        <InstallButton
          item={item}
          accent={accent}
          appVersion={appVersion}
          busy={busy}
          settling={settling}
          disabled={disabled}
          useLabel={useLabel}
          onInstall={onInstall}
          onUse={onUse}
          onSetup={onSetup}
          onOpenLibrary={onOpenLibrary}
        />
        <StarRating
          rating={item.rating}
          signedIn={signedIn}
          ratable={item.source !== 'first-party'}
          busy={ratingBusy}
          onRate={onRate}
          accent={accent}
        />
        {/* Marketplace bundles only: a first-party built-in has no server
            row for a favourite to attach to. */}
        {item.source !== 'first-party' && (
          <FavouriteButton bundleId={item.id} accent={accent} signedIn={signedIn} />
        )}
      </div>

      {item.tags.length > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
          {item.tags.map((t) => (
            <button
              key={t}
              onClick={() => onTag(t)}
              style={{
                padding: '3px 9px', borderRadius: 999, fontSize: 11, fontFamily: MONO,
                background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.6)',
                border: '1px solid rgba(255,255,255,0.09)', cursor: 'pointer',
              }}
            >#{t}</button>
          ))}
        </div>
      )}

      {item.description && item.description !== item.summary && (
        <Section title="About">
          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
            {item.description}
          </div>
        </Section>
      )}

      <Section title="Permissions">
        <PermissionList item={item} accent={accent} />
      </Section>

      <Section title="Versions">
        {history && history.versions.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {history.versions.map((v) => (
              <div key={v.version}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <span style={{ fontSize: 11.5, fontFamily: MONO, color: 'rgba(255,255,255,0.75)' }}>
                    v{v.version}
                  </span>
                  <span style={{ fontSize: 11, fontFamily: MONO, color: 'var(--text-muted)' }}>
                    {dateOf(v.approvedAt)}
                  </span>
                </div>
                {v.changelog && (
                  <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.55)', marginTop: 2, whiteSpace: 'pre-wrap' }}>
                    {v.changelog}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            No published version history.
          </div>
        )}
      </Section>

      <Section title="Reviews">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <ReviewForm
            bundleId={item.id}
            accent={accent}
            signedIn={signedIn}
            onPosted={() => setReviewKey((n) => n + 1)}
            onError={onReviewError}
          />
          <ReviewList bundleId={item.id} accent={accent} reloadKey={reviewKey} />
        </div>
      </Section>

      {item.source !== 'first-party' && (
        <Section title="Comments">
          <CommentsSection bundleId={item.id} accent={accent} signedIn={signedIn} />
        </Section>
      )}

      {/* A bundle's own board. Same forum, scoped to this id -- short
          reactions belong in Comments above, a question that needs an answer
          belongs in a topic. */}
      {item.source !== 'first-party' && (
        <Section title="Discussion">
          <div style={{
            borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)',
            display: 'flex', maxHeight: 420, overflow: 'hidden',
          }}>
            <ForumView accent={accent} signedIn={signedIn} bundleId={item.id} />
          </div>
        </Section>
      )}

      <Section title="Details">
        <div style={{
          display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '5px 14px',
          fontSize: 11, fontFamily: MONO, color: 'rgba(255,255,255,0.55)',
        }}>
          <span style={{ color: 'var(--text-muted)' }}>installs</span>
          <span>{item.downloads ?? '—'}</span>
          <span style={{ color: 'var(--text-muted)' }}>rating</span>
          <span>{item.rating ? `${item.rating.avg} (${item.rating.count})` : 'unrated'}</span>
          <span style={{ color: 'var(--text-muted)' }}>published</span>
          <span>{dateOf(history?.publishedAt ?? null)}</span>
          <span style={{ color: 'var(--text-muted)' }}>updated</span>
          <span>{dateOf(history?.updatedAt ?? null)}</span>
          <span style={{ color: 'var(--text-muted)' }}>category</span>
          <span>{item.category}</span>
          {item.minAppVersion && (
            <>
              <span style={{ color: 'var(--text-muted)' }}>needs app</span>
              <span>{item.minAppVersion}</span>
            </>
          )}
        </div>
      </Section>
    </div>
  );
}
