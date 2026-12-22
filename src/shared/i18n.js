const messages = { en: require('./locales/en.json'), es: require('./locales/es.json') }
const locales = { en: 'en-US', es: 'es-ES' }

function negotiate(saved, system = []) {
  for (const tag of [saved, ...system]) {
    try {
      const { language } = new Intl.Locale(tag)
      if (Object.hasOwn(locales, language)) return language
    } catch {}
  }
  return 'en'
}

function i18n(saved, system) {
  const language = negotiate(saved, system)
  const strings = messages[language]
  const formatter = new Intl.DateTimeFormat(locales[language], { dateStyle: 'medium', timeStyle: 'short' })
  return {
    language, strings, format: formatter.format,
    t: (key, vars = {}) => strings[key].replace(/{{(\w+)}}/g, (_, name) => vars[name] ?? '')
  }
}
function systemLanguages(app) {
  const tags = []
  try { tags.push(...(app.getPreferredSystemLanguages?.() || [])) } catch {}
  try { tags.push(app.getLocale()) } catch {}
  return tags
}
module.exports = { systemLanguages, i18n, negotiate, locales, messages }
