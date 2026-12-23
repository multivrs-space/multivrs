package space.multivrs;

import java.util.List;

/** @param next goes to {@code after} for the next page. Null at the end. */
public record DocumentPage<T>(List<Document<T>> documents, String next) {}
