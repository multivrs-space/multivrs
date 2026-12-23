package space.multivrs;

import java.util.List;

/**
 * One page of users, organizations or members.
 *
 * @param total how many there are in all
 */
public record Page<T>(List<T> data, long total) {}
