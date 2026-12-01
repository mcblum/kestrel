import type { Moment, Thread } from './sample.ts';

export function leftForLater(moments: Moment[]) {
  return moments.filter((m) => m.kind === 'deferred' && !moments.some((r) => r.resolves === m.id && r.at > m.at)).sort((a, b) => a.at - b.at);
}

export function rowLead(thread: Thread, moments: Moment[], now: number) {
  const oldest = leftForLater(moments)[0];
  if (!oldest) return { text: moments.filter((m) => m.kind === 'decision').sort((a, b) => b.at - a.at)[0]?.text ?? thread.leftOff };
  const minutes = Math.max(1, Math.floor((now - oldest.at) / 60000));
  const unit = minutes >= 1440 ? 'day' : minutes >= 60 ? 'hour' : 'minute';
  const count = Math.floor(minutes / { day: 1440, hour: 60, minute: 1 }[unit]);
  return { text: oldest.text, wait: count + ' ' + unit + (count === 1 ? '' : 's') };
}

export function threadOrder(threads: Thread[], children: (id: string) => Moment[]) {
  const ranked = threads
    .filter((t) => !t.into)
    .map((thread) => {
      const ms = children(thread.id);
      const deferred = leftForLater(ms).length > 0;
      const listed =
        deferred ||
        !!thread.note ||
        thread.touched ||
        ms.some((m) => m.mine) ||
        threads.some((t) => t.into === thread.id) ||
        new Set(ms.map((m) => m.session)).size > 1;
      const band = deferred ? 0 : new Set(ms.map((m) => m.project.name)).size > 1 ? 1 : 2;
      return { thread, listed, band, latest: Math.max(0, ...ms.map((m) => m.at)) };
    })
    .sort((a, b) => a.band - b.band || (a.band === 0 ? a.latest - b.latest : b.latest - a.latest));
  return { listed: ranked.filter((r) => r.listed).map((r) => r.thread), single: ranked.filter((r) => !r.listed).map((r) => r.thread) };
}

interface OpenItem {
  thread: Thread;
  moment: Moment;
  moved: boolean;
  spans: boolean;
}

export function stillOpenOrder(a: OpenItem, b: OpenItem) {
  return Number(b.moved) - Number(a.moved) || Number(b.spans) - Number(a.spans) || a.moment.at - b.moment.at;
}

export function bearingsBrief(threads: Thread[], moments: Moment[], lastVisit: number, now: number) {
  const ordered = moments.filter((m) => m.at <= now).sort((a, b) => b.at - a.at);
  const open: OpenItem[] = [];
  const moved: { thread: Thread; text: string; cites: Moment[]; at: number }[] = [];
  let pickup: { thread: Thread; moment: Moment; text: string } | undefined;
  for (const thread of threads.filter((t) => !t.done && !t.into)) {
    const ms = ordered.filter((m) => m.thread === thread.id);
    const deferred = leftForLater(ms);
    const oldest = deferred[0];
    if (oldest && oldest.at <= lastVisit) {
      open.push({ thread, moment: oldest, moved: ms.some((m) => m.at > oldest.at), spans: new Set(ms.map((m) => m.project.name)).size > 1 });
    } else if (ms[0] && ms[0] === ordered[0] && (deferred.length || thread.leftOff)) {
      pickup = { thread, moment: ms[0], text: deferred.at(-1)?.text ?? thread.leftOff };
    } else {
      const recent = ms.filter((m) => m.at > lastVisit && m.kind !== 'deferred');
      if (!recent[0]) continue;
      const claims = (thread.claims ?? [])
        .filter((c) => !c.inferred && c.cites.every((id) => ms.some((m) => m.id === id)))
        .map((claim) => ({ claim, score: recent.filter((m) => claim.cites.includes(m.id)).length }))
        .filter((c) => c.score)
        .sort((a, b) => b.score - a.score);
      const claim = claims[0]?.claim;
      moved.push({
        thread,
        at: recent[0].at,
        text: claim?.text ?? recent[0].text,
        cites: claim ? ms.filter((m) => claim.cites.includes(m.id)).reverse() : [recent[0]],
      });
    }
  }
  return { open: open.sort(stillOpenOrder).slice(0, 5), moved: moved.sort((a, b) => b.at - a.at).slice(0, 5), pickup };
}
