export function preferredLanguage(saved:string|null, browser:string) {
  if(saved==='en'||saved==='es') return saved
  return /^es/i.test(browser)?'es':'en'
}
