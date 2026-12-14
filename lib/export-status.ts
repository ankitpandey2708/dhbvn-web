/**
 * PDF export. `unavailable` while there is no data to export (loading / error);
 * `working` covers the lazy import + render, so double clicks can't export twice.
 */
export type ExportStatus = 'unavailable' | 'ready' | 'working' | 'failed';

/** True when the export button must be disabled. */
export const exportBlocked = (s: ExportStatus) => s === 'unavailable' || s === 'working';
