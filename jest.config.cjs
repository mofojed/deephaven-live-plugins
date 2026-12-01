const unitConfig = require('./jest.config.unit.cjs');
const lintConfig = require('./jest.config.lint.cjs');

module.exports = {
  projects: [...lintConfig.projects, ...unitConfig.projects],
};
