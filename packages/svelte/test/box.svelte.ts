/** A value that components follow. */
export function box<Value>(first: Value): { value: Value } {
  let value = $state(first);
  return {
    get value() {
      return value;
    },
    set value(next) {
      value = next;
    },
  };
}
