// His replies to a draft, written from the page — apart from it, so they
// can be checked on their own. Each line is one the notifier reads in a reply
// to the draft email (schedule_picture.parse_reply).

export function mailto(to, subject, body) {
  const query = [`subject=${encodeURIComponent(subject)}`];
  if (body) query.push(`body=${encodeURIComponent(body)}`);
  return `mailto:${to}?${query.join('&')}`;
}

// The buttons for one day of the draft. day is what draft.json says of it:
// {ref: 'Wed Dec 2', trips: [['M0560', changed?], ...], pickup: 'am' | 'pm' |
// 'day' | null, free: true when a trip could be picked up}. Returns
// [{title, buttons: [{text, line}, or {text, ask, hint, line: answer => line}]}].
export function dayButtons(day) {
  if (!day) return [];
  const groups = day.trips.map(([label, changed]) => ({
    title: label,
    buttons: [
      { text: 'Trading it', line: `${label} trade` },
      { text: 'Not flying it', line: `${label} drop` },
      { text: 'Leave at…', ask: `${label}: when you leave the house`,
        hint: '5:15a, or a flight like DL1234 Sun', line: answer => `${label} leave ${answer}` },
      { text: 'Home at…', ask: `${label}: when you're home`,
        hint: '7:45p, Wed 1:30a, or a flight like DL2697', line: answer => `${label} home ${answer}` },
      ...(changed ? [{ text: 'Undo my changes', line: `${label} keep` }] : []),
    ],
  }));
  if (day.free) {
    const parts = [['day', 'Might pick up'], ['am', 'Morning only'], ['pm', 'Afternoon only']];
    groups.push({
      title: day.pickup ? 'Day off · might pick up' : 'Day off',
      buttons: [
        ...parts.filter(([part]) => part !== day.pickup).map(([part, text]) => (
          { text, line: `pickup ${day.ref}${part === 'day' ? '' : ` ${part}`}` })),
        ...(day.pickup ? [{ text: 'Not picking up', line: `no pickup ${day.ref}` }] : []),
      ],
    });
  }
  return groups;
}
