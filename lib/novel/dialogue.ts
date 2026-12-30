import type { Label, Piece } from './core.ts';

const pairs = new Map([['“', '”'], ['「', '」'], ['『', '』'], ['‘', '’'], ['"', '"']]);
export interface QuoteState {
  ends: string[];
  speaker?: Label;
}

/** 只延续同一对引号中的说话人。保留本句语气，不沿用上一句的情绪、听者或手动单句纠正。 */
export function continueDialogue(pieces: Piece[], labels: Label[], previous?: QuoteState) {
  const ends = previous?.ends.slice() ?? [];
  let speaker = previous?.speaker;
  const resolved = labels.slice();
  for (const [i, piece] of pieces.entries()) {
    const label = labels[i];
    const continued = ends.length && piece.text[0] !== '“' && piece.text[0] !== '「' && piece.text[0] !== '『';
    if (continued && speaker) {
      resolved[i] = {
        id: piece.id,
        kind: '对白',
        name: speaker.name,
        gender: speaker.gender,
        main: speaker.main,
        tone: label?.tone ?? '自然',
        basis: speaker.basis === '轮次' ? '轮次' : '续句',
      };
    }
    for (const char of piece.text) {
      const end = pairs.get(char);
      if (char === ends.at(-1)) {
        ends.pop();
        if (!ends.length) speaker = undefined;
      } else if (end) {
        if (ends.includes(end)) {
          ends.length = 0;
          speaker = undefined;
        }
        ends.push(end);
      }
    }
    if (ends.length && !speaker && label?.kind === '对白' && (label.name || label.gender !== '未知'))
      speaker = label;
  }
  return { labels: resolved, open: ends.length ? { ends, speaker } : undefined };
}
