/**
 * @file detailSearchStyles.ts
 * @description detailSearchStyles
 * @module features/externalSearch
 */
import { injectXunleiSubtitleStyles } from '../../subtitles';

export function injectDetailSearchStyles(): void {
  if (!document.getElementById('jdb-external-search-styles')) {
    const style = document.createElement('style');
    style.id = 'jdb-external-search-styles';
    style.textContent = `
      .jdb-external-search-panel {
        align-items: center;
        gap: 0;
      }

      .jdb-external-search-links {
        display: inline-flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0.35rem;
        min-width: 0;
      }

      .jdb-external-search-link {
        display: inline-flex !important;
        align-items: center;
        gap: 0.25rem;
        text-decoration: none !important;
        margin: 0 !important;
        max-width: 9rem;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .jdb-external-search-icon {
        width: 0.875rem;
        height: 0.875rem;
        object-fit: contain;
        flex: 0 0 auto;
      }

      .jdb-external-search-hide {
        margin-left: 0.15rem;
        padding: 0 0.1rem;
        border: none;
        background: transparent;
        color: inherit;
        font-size: 0.625rem;
        line-height: 1;
        cursor: pointer;
        opacity: 0.4;
      }

      .jdb-external-search-link:hover .jdb-external-search-hide {
        opacity: 0.85;
      }

      .jdb-external-search-restore {
        margin-left: 0.25rem;
        padding: 0.1rem 0.4rem;
        border: 1px dashed currentColor;
        border-radius: 999px;
        background: transparent;
        color: inherit;
        font-size: 0.6875rem;
        line-height: 1.2;
        cursor: pointer;
        opacity: 0.65;
      }
    `;
    document.head.appendChild(style);
  }

  injectXunleiSubtitleStyles();
}
