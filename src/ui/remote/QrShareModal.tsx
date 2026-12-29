import React, { useMemo, useState } from 'react';
import { buildInviteUrl, type RemoteRole } from '../../remote/remoteProtocol';
import { generateQrMatrix, qrMatrixToSvgPath } from '../../utils/qrCode';

interface QrShareModalProps {
  open: boolean;
  role: RemoteRole;
  roomId: string;
  shareKey: string;
  readerCount?: number;
  onKickReadersAndRotate?: () => Promise<number | void>;
  onClose: () => void;
}

export const QrShareModal: React.FC<QrShareModalProps> = ({
  open,
  role,
  roomId,
  shareKey,
  readerCount,
  onKickReadersAndRotate,
  onClose,
}) => {
  const [qrMode, setQrMode] = useState<'url' | 'key'>('url');
  const [revealKey, setRevealKey] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [rotateStatus, setRotateStatus] = useState<string | null>(null);
  const [rotateError, setRotateError] = useState<string | null>(null);

  const inviteUrl = useMemo(() => buildInviteUrl(shareKey), [shareKey]);
  const qrPayload = qrMode === 'url' ? inviteUrl : shareKey;

  const qrSvg = useMemo(() => {
    if (!open || !qrPayload) return null;
    try {
      const mat = generateQrMatrix(qrPayload);
      return { ...qrMatrixToSvgPath(mat, 4), version: mat.version };
    } catch {
      return null;
    }
  }, [open, qrPayload]);

  if (!open) return null;

  const copyText = (id: string, text: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
      });
    }
  };

  const maskedKey = `${roomId}:${role === 'control' ? 'ctrl-' : 'rx-'}••••••••••`;

  const handleKickAndRotate = async () => {
    if (!onKickReadersAndRotate || rotating) return;
    if (!confirmRotate) {
      setConfirmRotate(true);
      setRotateStatus(null);
      setRotateError(null);
      window.setTimeout(() => setConfirmRotate(false), 4500);
      return;
    }
    setConfirmRotate(false);
    setRotating(true);
    setRotateError(null);
    try {
      const kicked = await onKickReadersAndRotate();
      const count = typeof kicked === 'number' ? kicked : 0;
      setRotateStatus(
        `✓ Rotated Read-Only key${count > 0 ? ` & kicked ${count} listener${count === 1 ? '' : 's'}` : ' (old key invalidated)'}`,
      );
    } catch (err) {
      setRotateError(err instanceof Error ? err.message : String(err));
    } finally {
      setRotating(false);
    }
  };

  return (
    <div
      className="modal-backdrop sweep-id-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Share WebSDR Access QR Code"
      onClick={onClose}
    >
      <div className="qr-share-modal" onClick={(e) => e.stopPropagation()}>
        <div className="qr-share-head">
          <div>
            <div className="qr-share-title-row">
              <h3>{role === 'control' ? 'Share Control Access' : 'Share Read-Only Access'}</h3>
              <span className={`sweep-pill ${role === 'control' ? 'emerald' : 'cyan'}`}>
                {role === 'control' ? 'CONTROL' : 'READ-ONLY'}
              </span>
            </div>
            <span className="device-meta">
              {role === 'control'
                ? 'Allows full remote hardware tuning, gain & Sweep control'
                : 'Listeners can watch the waterfall, tune VFO inside span & decode locally (no hardware control)'}
            </span>
          </div>
          <button type="button" className="btn-tiny" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="qr-share-tabs">
          <button
            type="button"
            className={`btn-tiny ${qrMode === 'url' ? 'btn-play' : ''}`}
            onClick={() => setQrMode('url')}
            title="Scan with phone camera to open WebSDR pre-filled with this key (key is scrubbed from URL immediately)"
          >
            Invite Link QR (Scan to Join)
          </button>
          <button
            type="button"
            className={`btn-tiny ${qrMode === 'key' ? 'btn-play' : ''}`}
            onClick={() => setQrMode('key')}
            title="Encode just the compact Room Key string"
          >
            Raw Key QR
          </button>
        </div>

        <div className="qr-share-canvas-wrap">
          {qrSvg ? (
            <svg
              viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
              className="qr-share-svg"
              shapeRendering="crispEdges"
              role="img"
              aria-label={`QR code for ${role === 'control' ? 'Control' : 'Read-Only'} room ${roomId}`}
            >
              <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
              <path d={qrSvg.pathD} fill="#020617" />
            </svg>
          ) : (
            <div className="device-meta">Unable to encode QR (URL exceeds 213 bytes).</div>
          )}
        </div>

        <div className="qr-share-key-block">
          <div className="field-label-row">
            <span>Room Key</span>
            <button
              type="button"
              className="btn-tiny"
              onClick={() => setRevealKey((v) => !v)}
            >
              {revealKey ? 'Hide Key' : 'Reveal Key'}
            </button>
          </div>
          <div className="remote-key-val mono">{revealKey ? shareKey : maskedKey}</div>
        </div>

        <div className="qr-share-actions">
          <button
            type="button"
            className="btn-tiny btn-play"
            onClick={() => copyText('url', inviteUrl)}
          >
            {copiedId === 'url' ? '✓ Copied Invite Link' : 'Copy Invite Link'}
          </button>
          <button
            type="button"
            className="btn-tiny"
            onClick={() => copyText('key', shareKey)}
          >
            {copiedId === 'key' ? '✓ Copied Key' : 'Copy Raw Key'}
          </button>
        </div>

        {role === 'readonly' && onKickReadersAndRotate && (
          <div className="qr-share-danger-zone">
            <div className="qr-share-danger-row">
              <span className="device-meta">
                {typeof readerCount === 'number'
                  ? `${readerCount} read-only listener${readerCount === 1 ? '' : 's'} connected`
                  : 'Invalidate current Read-Only key'}
              </span>
              <button
                type="button"
                className={`btn-tiny ${confirmRotate ? 'btn-danger' : 'btn-warn'}`}
                disabled={rotating}
                onClick={() => void handleKickAndRotate()}
                title="Disconnect all read-only listeners and mint a brand-new Read-Only key without dropping your Control session"
              >
                {rotating
                  ? 'Rotating…'
                  : confirmRotate
                    ? 'Confirm: Kick All & Rotate'
                    : '⟲ Kick Readers & Rotate Key'}
              </button>
            </div>
            {rotateStatus && <div className="qr-share-status mono">{rotateStatus}</div>}
            {rotateError && <div className="error-strip">{rotateError}</div>}
          </div>
        )}
      </div>
    </div>
  );
};
