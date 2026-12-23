/** Convert a chat reply to short utterances without reading raw URLs or code. */
export function speechChunks(content: string, limit = 500): string[] {
  const parts: string[] = [];
  const words = content
    .replace(/```[\s\S]*?(```|$)/g, ' Code is on screen. ')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^[#>\-]+\s*/gm, '')
    .replace(/[*_`|]/g, '')
    .trim().split(/\s+/).filter(Boolean);
  let line = '';
  for (const word of words) {
    if (line && line.length + 1 + word.length > limit) {
      parts.push(line);
      line = '';
    }
    for (let i = 0; i < word.length; i += limit) {
      if (word.length - i > limit) parts.push(word.slice(i, i + limit));
      else line = (line + ' ' + word.slice(i)).trim();
    }
  }
  if (line) parts.push(line);
  return parts;
}

export function appendTranscript(draft: string, transcript: string) {
  const result = [draft.trimEnd(), transcript.trim()].filter(Boolean).join(' ');
  if (result.length > 4000) throw new Error('This would exceed 4,000 characters. Try a shorter recording.');
  return result;
}
