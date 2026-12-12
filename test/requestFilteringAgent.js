// Jest 23 cannot load ES modules, and request-filtering-agent is ESM-only. Load it with
// Node's own require(), which supports ES modules on Node >= 22.12.
//
// The package then lives outside Jest's sandbox, where `instanceof Error` is false for
// errors created in tests or in src/. It would replace such an error thrown by a
// `filter` with its own, dropping `code`. So rethrow them as errors from its realm.
const nodeRequire = process
  .getBuiltinModule('module')
  .createRequire(__filename);
const NativeError = process.getBuiltinModule('vm').runInThisContext('Error');
const agent = nodeRequire('request-filtering-agent');

function wrapOptions(options) {
  if (!options || !options.filter) return options;
  const { filter } = options;
  return {
    ...options,
    filter: (...args) => {
      try {
        return filter(...args);
      } catch (e) {
        throw Object.assign(new NativeError(e.message), { code: e.code });
      }
    },
  };
}

module.exports = {
  ...agent,
  RequestFilteringHttpAgent: class extends agent.RequestFilteringHttpAgent {
    constructor(options) {
      super(wrapOptions(options));
    }
  },
  RequestFilteringHttpsAgent: class extends agent.RequestFilteringHttpsAgent {
    constructor(options) {
      super(wrapOptions(options));
    }
  },
};
