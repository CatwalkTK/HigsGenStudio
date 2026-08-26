const clean = (value, max = 12000) => String(value ?? '').trim().slice(0, max);

export const dialogueLanguageLock = ({ dialogue = '', language = '' } = {}) => {
  const inputDialogue = clean(dialogue);
  const declaredLanguage = clean(language, 120);
  if (!inputDialogue && !declaredLanguage) return '';
  return [
    'DIALOGUE LANGUAGE LOCK (MANDATORY):',
    declaredLanguage
      ? `Declared input language: ${declaredLanguage}.`
      : 'The input language of each dialogue line is the language and writing system in which that line is written.',
    'Speak every dialogue line in exactly the same language and writing system as entered by the user.',
    'Do not translate, localize, paraphrase, code-switch, or substitute another language.',
    'Preserve the exact wording of quoted dialogue, including names and intentional foreign terms.',
  ].join('\n');
};

export const appendDialogueLanguageLock = (prompt, options = {}) => [
  clean(prompt),
  dialogueLanguageLock(options),
].filter(Boolean).join('\n\n');
