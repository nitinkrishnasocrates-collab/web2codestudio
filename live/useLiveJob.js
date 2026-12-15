import { useEffect, useRef, useState } from 'react';
import { applyEvent, createState } from './liveState.js';

// Subscribes to /api/jobs/:id/events. State lives in a ref and is rendered at most once per animation frame,
// so thousands of events per second cost one React render per frame. EventSource reconnects by itself and
// resumes from the last event id; if events were missed we resync from /snapshot.
export function useLiveJob(jobId) {
  const ref = useRef(null), [version, setVersion] = useState(0);
  useEffect(() => {
    if (!jobId) { ref.current = null; setVersion(v => v + 1); return; }
    const st = createState(); ref.current = st;
    let raf = 0, es = null, dead = false;
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; setVersion(v => v + 1); }); };
    const resync = async () => {
      try {
        const r = await fetch(`/api/jobs/${jobId}/snapshot`); if (!r.ok || dead) return;
        const s = await r.json(); applyEvent(st, { type: 'snapshot', ...s });
        if (s.zip) st.zip = { phase: 'ready', ...s.zip };
        schedule();
      } catch { /* the next event or reconnect will try again */ }
    };
    es = new EventSource(`/api/jobs/${jobId}/events`);
    es.onopen = () => { st.connected = true; schedule(); };
    es.onerror = () => { st.connected = false; schedule(); };
    es.onmessage = m => {
      let ev; try { ev = JSON.parse(m.data); } catch { return; }
      const r = applyEvent(st, ev);
      if (r === 'gap') resync();
      if (ev.type === 'stream_end') { es.close(); st.connected = false; }
      if (r) schedule();
    };
    schedule();
    return () => { dead = true; es?.close(); if (raf) cancelAnimationFrame(raf); };
  }, [jobId]);
  return { st: ref.current, version };
}
