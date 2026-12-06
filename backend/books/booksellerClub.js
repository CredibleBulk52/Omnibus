'use strict';
// ─── The bookseller and the book club (2026-12-05; claude/BOOKS_CLUB_PLAN.md stage 2) ───
// Discussion questions for the club's book, on a host's click (no AI without a click). From the book's own text: the
// notes on each part that the recaps keep (bookStory.js, written once per book; the whole book, since the club meets
// after reading it), plus its description. When the text cannot be read, from the description and what he knows,
// and the page says so. One call to Long Answers, no web search. Kept per read (book_club_questions); asking again
// replaces them. Counted as spending (ai_usage kind 'books-club'), not as a reader's question.
const crypto = require('crypto');

const clean = (v, n = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const MAX_TURNS = 3;
const QUESTIONS = { name: 'questions', description: 'The discussion questions. Always end with this.',
  input_schema: { type: 'object', additionalProperties: false, required: ['intro', 'questions'], properties: {
    intro: { type: 'string', description: 'One or two sentences in character, to open the discussion.' },
    questions: { type: 'array', minItems: 5, maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['question'], properties: {
      question: { type: 'string', description: 'One open question a group can talk about for a while: about choices, characters, themes, the ending, the writing. No yes-or-no questions.' },
      about: { type: 'string', description: 'A word or two: Characters, Ending, Themes, Writing, Setting, Ideas, History…' } } } } } } };

function createClubQuestions({ db, callModel, cfg, story = null, logger = null, today = () => new Date().toISOString().slice(0, 10) }) {
  async function write({ bookId, title, userId = '' }) {
    const c = cfg();
    const b = bookId ? db.prepare('SELECT id, title, description, first_published, year FROM books WHERE id = ?').get(bookId) : null;
    const authors = b ? db.prepare(`SELECT p.name FROM book_credits c JOIN book_people p ON p.id = c.person_id WHERE c.book_id = ? AND c.role IN ('author', 'editor') ORDER BY c.role = 'editor', c.position`).all(b.id).map(r => r.name) : [];
    let notes = null, from = 'description';
    if (story && b) {
      try {
        const s = await story.storySoFar(b.id, { whole: true, userId, title: b.title });
        if (!s.error && s.parts?.length) { notes = s.parts.map(p => `${p.part}: ${p.notes}`).join('\n'); from = 'text'; }
      } catch (e) { logger?.warn?.('books-club', `The book's notes could not be read: ${e.message}`); }
    }
    const desc = clean(String(b?.description || '').replace(/<[^>]+>/g, ' '), 2500);
    const text = `THE CLUB'S BOOK: "${b?.title || title}"${authors.length ? ` by ${authors.join(', ')}` : ''}${b?.first_published || b?.year ? ` (${String(b.first_published || b.year).slice(0, 4)})` : ''}.
${desc ? `DESCRIPTION: ${desc}\n` : ''}${notes ? `NOTES ON EACH PART OF THE BOOK (from its own text, in order; the whole book):\n${notes.slice(0, 60000)}` : 'The book\'s text could not be read: work from the description and what you know of the book, and keep to what you are sure of.'}`;
    const system = `You are ${c.name}, the bookseller of the reading room in Omnibus. A book club has read the whole of this book and meets to talk about it; its host asks you for discussion questions.
Write 6 to 10 open questions that start a real conversation: characters' choices, themes, the ending, the writing, what the book leaves open. Spoilers are fine (everyone has finished). Ground each question in what happens in the book; never invent events or characters. Plain, warm wording in the questions themselves; your intro is in character (weary, superior, precise, one or two sentences).
Finish with the questions tool.`;
    const jobId = crypto.randomUUID();
    const usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };
    let convo = [{ role: 'user', content: text }], out = null;
    try {
      for (let turn = 0; turn < MAX_TURNS && !out; turn++) {
        const data = await callModel({ model: c.longModel, max_tokens: 2500, system: [{ type: 'text', text: system }], tools: [QUESTIONS],
          messages: turn === MAX_TURNS - 1 ? [...convo, { role: 'user', content: 'Give the questions now with the questions tool.' }] : convo, tool_choice: { type: 'auto' } },
        { task: 'long_answer', source: 'books-club', jobId });
        usage.model_calls++; usage.input_tokens += data.usage?.input_tokens || 0; usage.output_tokens += data.usage?.output_tokens || 0;
        const blocks = Array.isArray(data.content) ? data.content : [];
        const q = blocks.find(x => x.type === 'tool_use' && x.name === 'questions');
        if (q) { out = q.input || {}; break; }
        const other = blocks.filter(x => x.type === 'tool_use');
        convo = [...convo, { role: 'assistant', content: blocks }, other.length ? { role: 'user', content: other.map(u => ({ type: 'tool_result', tool_use_id: u.id, content: 'Use the questions tool.' })) } : { role: 'user', content: 'Use the questions tool.' }];
      }
    } catch (e) {
      logger?.error?.('books-club', 'Discussion questions failed', { error: e.message });
      return { status: 502, body: { error: `${c.name} could not write the questions: ${e.response?.data?.error?.message || e.message}` } };
    }
    const questions = (Array.isArray(out?.questions) ? out.questions : []).map(q => ({ question: clean(q?.question, 500), about: clean(q?.about, 30) || undefined })).filter(q => q.question).slice(0, 10);
    if (questions.length < 3) return { status: 502, body: { error: `${c.name} gave no usable questions. Try again.` } };
    try {
      db.prepare(`INSERT INTO ai_usage (user_id, day, model, input_tokens, output_tokens, model_calls, kind, ok) VALUES (?,?,?,?,?,?,'books-club',1)`)
        .run(userId, today(), c.longModel, usage.input_tokens, usage.output_tokens, usage.model_calls);
    } catch { /* usage table absent (tests) */ }
    logger?.info?.('books-club', 'Discussion questions', { book: bookId, from, questions: questions.length });
    return { status: 200, body: { intro: clean(out.intro, 600), questions, from, by: 'bookseller', byName: c.name, model: c.longModel } };
  }
  return { write };
}

module.exports = { createClubQuestions };
