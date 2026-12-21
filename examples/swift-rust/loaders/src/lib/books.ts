export interface Book {
  id: string;
  title: string;
  author: string;
  year: number;
}

const books: Book[] = [
  { id: "dune", title: "Dune", author: "Frank Herbert", year: 1965 },
  { id: "neuromancer", title: "Neuromancer", author: "William Gibson", year: 1984 },
  { id: "kindred", title: "Kindred", author: "Octavia E. Butler", year: 1979 },
];

// Stands in for a database call.
export async function listBooks(): Promise<Book[]> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  return books;
}

export async function findBook(id: string): Promise<Book | undefined> {
  return (await listBooks()).find((book) => book.id === id);
}
