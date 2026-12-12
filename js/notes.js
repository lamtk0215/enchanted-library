import { db, generateId, nowISO } from './database.js';

export async function addNote({ bookId, copyId = null, content, page = null }) {
  const clean = String(content || '').trim();
  if (!clean) throw new Error('Note content is required');
  const ts = nowISO();
  const note = {
    id: generateId(),
    bookId,
    copyId,
    content: clean,
    page: page !== null && page !== '' ? Number(page) : null,
    createdAt: ts,
    updatedAt: ts
  };
  await db.notes.add(note);
  return note;
}

export async function updateNote(noteId, content, page = null) {
  const existing = await db.notes.get(noteId);
  if (!existing) throw new Error('Note not found');
  const clean = String(content || '').trim();
  if (!clean) throw new Error('Note content is required');
  const updated = {
    ...existing,
    content: clean,
    page: page !== null && page !== '' ? Number(page) : null,
    updatedAt: nowISO()
  };
  await db.notes.put(updated);
  return updated;
}

export async function deleteNote(noteId) {
  await db.notes.delete(noteId);
}

export async function getNotesForBook(bookId) {
  const notes = await db.notes.where('bookId').equals(bookId).toArray();
  return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getAllNotes() {
  return db.notes.toArray();
}
