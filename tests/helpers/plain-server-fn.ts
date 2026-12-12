/** createServerFn reduced to "validate, then run the handler". */
export const plainServerFn = () => {
  let validate: (d: unknown) => unknown = (d) => d;
  let context: unknown = {};
  const b: any = {
    middleware: () => b,
    inputValidator: (v: (d: unknown) => unknown) => ((validate = v), b),
    handler:
      (h: (ctx: { data: unknown; context: unknown }) => unknown) =>
      (opts: { data?: unknown; context?: unknown } = {}) =>
        h({ data: validate(opts.data), context: opts.context ?? context }),
  };
  return b;
};
