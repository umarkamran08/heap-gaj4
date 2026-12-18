module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // ADDED: not on the quickstart. With today's `init` (React Native 0.89.1) the first bundle fails with
  // "Export namespace should be first transformed by `@babel/plugin-transform-export-namespace-from`"
  // (node_modules/zod/v4/classic/external.js). The error names this plugin; FINDINGS.md #2 (minor).
  plugins: ['@babel/plugin-transform-export-namespace-from'],
};
