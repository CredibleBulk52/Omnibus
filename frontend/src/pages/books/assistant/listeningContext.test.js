import { expect, test } from 'vitest';
import { booksPageContext, listeningContext } from './BooksAssistant';

// Mortimer and the audiobook player (2026-12-06): the player page, and what is playing on any page.
test('the player page and the book playing go with each question', () => {
  expect(booksPageContext('/books/listen/bk_1')).toEqual({ page: 'listen', bookId: 'bk_1' });
  expect(listeningContext(null)).toEqual({});
  const chapters = [{ title: 'Opening Credits', start: 0, end: 30 }, { title: 'Chapter 1', start: 30, end: 630 }];
  const p = { session: { book: { id: 'bk_1' }, copy: { chapters } }, position: 330, duration: 1000, chapter: chapters[1], chapterIndex: 1 };
  expect(listeningContext(p)).toEqual({ listenBookId: 'bk_1', listenPosition: '330', listenDuration: '1000', listenChapter: 'Chapter 1', listenChapterIndex: '1', listenChapterCount: '2', listenWithin: '0.5' });
});
