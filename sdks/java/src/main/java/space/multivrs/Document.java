package space.multivrs;

import java.time.Instant;

/**
 * A document: what you put in it, and what every one has.
 *
 * @param version goes up by one with every change
 * @param score how well it matched, when it was searched for, or null
 */
public record Document<T>(String id, long version, Instant createdAt, Instant updatedAt, Double score, T body) {}
