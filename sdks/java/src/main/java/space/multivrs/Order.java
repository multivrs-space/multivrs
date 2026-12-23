package space.multivrs;

public enum Order {
  ASC,
  DESC;

  String text() {
    return this == ASC ? "asc" : "desc";
  }
}
