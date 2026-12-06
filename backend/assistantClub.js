'use strict';
// ─── Comic Book Guy and the book club (2026-12-05; claude/CLUB_ACROSS_SIDES.md) ───
// User: on the Comics side he does Mortimer's club job. Discussion questions for the club's read, on a host's click
// (no AI without a click), in his own voice. A comic read is grounded in its issues: titles, the ComicInfo summaries
// and, when recaps already stored them, the page-by-page notes (free; nothing new is read). A book read uses its
// description. One call to Long Answers, no web search. Kept per read in book_club_questions, shared with the Books
// side and signed (by: 'cbg'); asking again on either side replaces them. Counted as spending (ai_usage kind
// 'cbg-club'), not as a reader's question.
const crypto = require('crypto');

const clean = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const MAX_TURNS = 3;
const MAX_ISSUES = 80;
const MAX_TEXT = 60000;
const QUESTIONS = { name: 'questions', description: 'The discussion questions. Always end with this.',
  input_schema: { type: 'object', additionalProperties: false, required: ['intro', 'questions'], properties: {
    intro: { type: 'string', description: 'One or two sentences in character, to open the discussion.' },
    questions: { type: 'array', minItems: 5, maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['question'], properties: {
      question: { type: 'string', description: 'One open question a group can talk about for a while, in your voice: about choices, characters, themes, the ending, the art and storytelling. No yes-or-no questions.' },
      about: { type: 'string', description: 'A word or two: Characters, Ending, Themes, Art, Continuity, Writing, Ideas…' } } } } } } };

// Page-by-page notes recaps stored for an issue, as a few lines (null when there are none).
function storedNotes(recaps, bookId) {
  try {
    const row = recaps?.synopses?.stored(bookId);
    if (!row || row.status !== 'ok' || !row.notes) return null;
    const n = JSON.parse(row.notes);
    let scenes = [];
    if (Array.isArray(n)) scenes = n;
    else if (Array.isArray(n?.beats)) scenes = n.beats;
    else if (Array.isArray(n?.record?.stories)) for (const st of n.record.stories) scenes.push(...(st.scenes || []));
    const text = scenes.map(sc => clean(sc?.what, 240)).filter(Boolean).join(' ');
    return text ? text.slice(0, 1200) : null;
  } catch { return null; }
}
const tag = (x, t) => { const m = String(x || '').match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'") : ''; };

function createCbgClubQuestions({ db, callModel, cfg, recaps = null, logger = null, today = () => new Date().toISOString().slice(0, 10) }) {
  // What he works from: a comic's issues, or a book's description. → { text, from }
  function material({ title, bookId, comic }) {
    if (comic) {
      const ids = (comic.issues || []).slice(0, MAX_ISSUES);
      const q = db.prepare(`SELECT sb.id, sb.issue_number, sb.title, sb.comicinfo, ss.name AS series, ss.year FROM scanned_books sb
        LEFT JOIN scanned_series ss ON ss.id = sb.series_id WHERE sb.id = ?`);
      let notes = 0;
      const lines = ids.map((id, i) => {
        let b = null; try { b = q.get(id); } catch { b = null; }
        if (!b) return null;
        const name = `${tag(b.comicinfo, 'Series') || b.series || '?'}${b.year ? ` (${b.year})` : ''} #${tag(b.comicinfo, 'Number') || b.issue_number || '?'}${tag(b.comicinfo, 'Title') || b.title ? ` "${tag(b.comicinfo, 'Title') || b.title}"` : ''}`;
        const writer = tag(b.comicinfo, 'Writer'), art = tag(b.comicinfo, 'Penciller');
        const sum = clean(tag(b.comicinfo, 'Summary').replace(/<[^>]+>/g, ' '), 600);
        const read = storedNotes(recaps, b.id); if (read) notes++;
        return `${i + 1}. ${name}${writer ? `; written by ${writer}` : ''}${art ? `; pencils ${art}` : ''}${read ? `\n   What happens: ${read}` : sum ? `\n   Summary: ${sum}` : ''}`;
      }).filter(Boolean);
      const more = (comic.issues || []).length > ids.length ? `\n(and ${comic.issues.length - ids.length} more issues)` : '';
      const text = `THE CLUB'S READ: "${comic.title}", a ${String(comic.label || 'comic').toLowerCase()}${comic.sub ? ` (${comic.sub})` : ''}, ${(comic.issues || []).length} issue${(comic.issues || []).length === 1 ? '' : 's'} in the club's library.
THE ISSUES, IN READING ORDER${notes ? ' (with notes on what happens, where kept)' : ''}:
${lines.join('\n') || '(none could be read)'}${more}`.slice(0, MAX_TEXT);
      return { text: notes ? text : `${text}\nNo page-by-page notes are kept for these issues: work from the summaries and what you know of the story, and keep to what you are sure of.`, from: notes ? 'text' : 'description' };
    }
    const b = bookId ? db.prepare('SELECT id, title, description, first_published, year FROM books WHERE id = ?').get(bookId) : null;
    let authors = [];
    try { authors = b ? db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`).all(b.id).map(r => r.name) : []; } catch { authors = []; }
    const desc = clean(String(b?.description || '').replace(/<[^>]+>/g, ' '), 2500);
    return { text: `THE CLUB'S READ: the novel "${b?.title || title}"${authors.length ? ` by ${authors.join(', ')}` : ''}${b?.first_published || b?.year ? ` (${String(b.first_published || b.year).slice(0, 4)})` : ''}.
${desc ? `DESCRIPTION: ${desc}\n` : ''}Work from the description and what you know of the book, and keep to what you are sure of.`, from: 'description' };
  }

  async function write({ title, bookId = null, comic = null, userId = '' }) {
    const c = cfg();
    const { text, from } = material({ title, bookId, comic });
    const system = `You are ${c.name} (Comic Book Guy, Jeff Albertson, from The Simpsons), who minds the counter of Omnibus, a private comic-book library. Its book club has finished this read and meets to talk about it; the host asks you for discussion questions.
Write 6 to 10 open questions that start a real conversation: characters' choices, themes, the ending, the art and the storytelling, continuity and what the story leaves open. Spoilers are fine (everyone has finished).
Every question in your voice: pompous, pedantic, theatrical, a devastatingly specific reference to another fictional universe now and then, mock outrage at the creative decisions worth arguing about. But each must still be a question a group can really discuss, grounded in what happens; never invent events, characters or issues. Your intro is one or two sentences in character (a "Worst. ___. Ever." or "Best. ___. Ever." at most once).
Finish with the questions tool.`;
    const jobId = crypto.randomUUID();
    const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };
    let convo = [{ role: 'user', content: text }], out = null;
    try {
      for (let turn = 0; turn < MAX_TURNS && !out; turn++) {
        const data = await callModel({ model: c.longModel, max_tokens: 2500, system: [{ type: 'text', text: system }], tools: [QUESTIONS],
          messages: turn === MAX_TURNS - 1 ? [...convo, { role: 'user', content: 'Give the questions now with the questions tool.' }] : convo, tool_choice: { type: 'auto' } },
        { task: 'long_answer', source: 'cbg-club', jobId });
        usage.model_calls++; usage.input_tokens += data?.usage?.input_tokens || 0; usage.output_tokens += data?.usage?.output_tokens || 0;
        const blocks = Array.isArray(data?.content) ? data.content : [];
        const q = blocks.find(x => x.type === 'tool_use' && x.name === 'questions');
        if (q) { out = q.input || {}; break; }
        const other = blocks.filter(x => x.type === 'tool_use');
        convo = [...convo, { role: 'assistant', content: blocks }, other.length ? { role: 'user', content: other.map(u => ({ type: 'tool_result', tool_use_id: u.id, content: 'Use the questions tool.' })) } : { role: 'user', content: 'Use the questions tool.' }];
      }
    } catch (e) {
      logger?.error?.('assistant', 'Club discussion questions failed', { error: e.message });
      return { status: 502, body: { error: `${c.name} could not write the questions: ${e.response?.data?.error?.message || e.message}` } };
    }
    const questions = (Array.isArray(out?.questions) ? out.questions : []).map(q => ({ question: clean(q?.question, 600), about: clean(q?.about, 30) || undefined })).filter(q => q.question).slice(0, 10);
    if (questions.length < 3) return { status: 502, body: { error: `${c.name} gave no usable questions. Try again.` } };
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, kind, ok) VALUES (?,?,?,?,?,?,'cbg-club',1)`)
        .run(userId, today(), c.longModel, usage.input_tokens, usage.output_tokens, usage.model_calls);
    } catch { /* usage table absent (tests) */ }
    logger?.info?.('assistant', 'Club discussion questions', { comic: comic ? `${comic.kind}:${comic.id}` : null, book: bookId, from, questions: questions.length });
    return { status: 200, body: { intro: clean(out.intro, 600), questions, from, by: 'cbg', byName: c.name, model: c.longModel } };
  }
  return { write, material };
}

module.exports = { createCbgClubQuestions };
