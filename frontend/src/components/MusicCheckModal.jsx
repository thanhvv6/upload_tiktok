// frontend/src/components/MusicCheckModal.jsx
import React, { useEffect, useRef, useState } from 'react';
import {
  X, StopCircle, Music, Play,
  CheckCircle2, XCircle, AlertCircle, Loader2, Hash,
} from 'lucide-react';

export default function MusicCheckModal({ isOpen, profileId, profileName, onClose }) {
  const [jobId, setJobId] = useState(null);
  const [songs, setSongs] = useState([]); // [{ song, found: null|bool, matchedTitle, matchedDesc }]
  const [isDone, setIsDone] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [hasStarted, setHasStarted] = useState(false);
  const [error, setError] = useState(null);
  const esRef = useRef(null);
  const listEnd = useRef(null);

  useEffect(() => {
    listEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [songs]);

  useEffect(() => {
    if (!isOpen) return;
    setJobId(null);
    setSongs([]);
    setIsDone(false);
    setHasStarted(false);
    setIsStarting(false);
    setError(null);
  }, [isOpen]);

  useEffect(() => () => esRef.current?.close(), []);

  const startCheck = async () => {
    if (isStarting) return;
    setIsStarting(true);
    setError(null);
    try {
      const res = await fetch('/api/music-check/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start job');
      setSongs(data.songs.map((song) => ({ song, found: null, matchedTitle: null, matchedDesc: null })));
      setHasStarted(true);
      setJobId(data.jobId);
      openStream(data.jobId);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsStarting(false);
    }
  };

  function openStream(jid) {
    const es = new EventSource(`/api/music-check/stream/${jid}`);
    esRef.current = es;

    es.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      if (ev.type === 'song') {
        setSongs((prev) => prev.map((row, i) => (
          i === ev.index
            ? { ...row, found: ev.found, matchedTitle: ev.matchedTitle, matchedDesc: ev.matchedDesc }
            : row
        )));
      } else if (ev.type === 'error') {
        setError(ev.message);
      } else if (ev.type === 'all_done') {
        setIsDone(true);
        es.close();
      }
    };

    es.onerror = () => {
      es.close();
      const poll = setInterval(async () => {
        try {
          const r = await fetch(`/api/music-check/status/${jid}`);
          if (!r.ok) { clearInterval(poll); setIsDone(true); return; }
          const data = await r.json();
          if (data.status === 'done' || data.status === 'cancelled') {
            clearInterval(poll);
            setIsDone(true);
          }
        } catch { clearInterval(poll); }
      }, 3000);
    };
  }

  const handleClose = async () => {
    esRef.current?.close();
    if (jobId && !isDone) {
      await fetch(`/api/music-check/cancel/${jobId}`, { method: 'DELETE' }).catch(() => {});
    }
    onClose();
  };

  if (!isOpen) return null;

  const checkedCount = songs.filter((s) => s.found !== null).length;
  const foundCount = songs.filter((s) => s.found === true).length;

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="glass modal-card"
        style={{ maxWidth: '620px', width: '100%' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* ── Header ── */}
        <div className="modal-header">
          <h2>
            <Music size={20} color="var(--primary)" />
            Check nhạc
          </h2>
          <button className="modal-close" onClick={handleClose}>
            <X size={16} />
          </button>
        </div>

        {/* ── Body ── */}
        <div className="modal-body" style={{ overflow: 'visible' }}>
          {error && (
            <div className="stats-error-banner">
              <AlertCircle size={16} />
              {error}
            </div>
          )}

          {!hasStarted && !isStarting && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.6 }}>
                Sẽ mở profile <strong>{profileName}</strong>, up một video test rồi tìm lần lượt
                từng bài trong <code>list-music.txt</code> trên panel Sounds của TikTok để xem
                bài nào tìm được, bài nào không. Không đăng video, không gắn nhạc thật.
              </div>
            </div>
          )}

          {isStarting && (
            <div className="stats-empty-state">
              <Loader2 size={28} className="stats-spinner" color="var(--primary)" />
              <span>Đang khởi động trình check nhạc...</span>
            </div>
          )}

          {hasStarted && songs.length > 0 && (
            <div className="stats-summary">
              <div className="stats-summary-card">
                <div className="stats-summary-value">{checkedCount}/{songs.length}</div>
                <div className="stats-summary-label">
                  <Hash size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                  Đã check
                </div>
              </div>
              <div className="stats-summary-card">
                <div className="stats-summary-value">{foundCount}</div>
                <div className="stats-summary-label">
                  <CheckCircle2 size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                  Tìm thấy
                </div>
              </div>
              <div className="stats-summary-card">
                <div className="stats-summary-value">{checkedCount - foundCount}</div>
                <div className="stats-summary-label">
                  <XCircle size={12} style={{ marginRight: 4, verticalAlign: -2 }} />
                  Không thấy
                </div>
              </div>
            </div>
          )}

          {hasStarted && (
            <div className="modal-scroll" style={{ maxHeight: '50vh', overflowY: 'auto' }}>
              <div className="stats-log-panel">
                {songs.map((row, i) => (
                  <div key={i} className="stats-log-row" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ flexShrink: 0, width: 18, textAlign: 'center' }}>
                      {row.found === null ? (
                        <Loader2 size={14} className="stats-spinner" color="var(--text-muted)" />
                      ) : row.found ? (
                        <CheckCircle2 size={14} color="var(--success)" />
                      ) : (
                        <XCircle size={14} color="var(--error)" />
                      )}
                    </span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: '0.8rem' }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {row.song}
                      </div>
                      {row.found && row.matchedTitle && (
                        <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          → "{row.matchedTitle}" — {row.matchedDesc}
                        </div>
                      )}
                    </span>
                    {row.found === false && (
                      <span className="stats-log-badge restricted">Không thấy</span>
                    )}
                  </div>
                ))}
                <div ref={listEnd} />
              </div>

              {isDone && (
                <div className="stats-done-banner">
                  <CheckCircle2 size={18} />
                  Hoàn thành! {foundCount}/{songs.length} bài tìm thấy trên TikTok.
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Footer ── */}
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={handleClose}>
            <StopCircle size={14} />
            {(!hasStarted || isDone) ? 'Đóng' : 'Hủy'}
          </button>
          {!hasStarted && (
            <button
              className="btn btn-primary"
              onClick={startCheck}
              disabled={isStarting}
              style={{ gap: 8 }}
            >
              {isStarting ? <Loader2 size={14} className="stats-spinner" /> : <Play size={14} />}
              Bắt đầu check
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
