import { CUSTOM_VOICE_ID, VOICE_GROUPS } from './voices.ts';

export function fillVoices(select: HTMLSelectElement, customLabel = '自定义音色') {
  for (const group of VOICE_GROUPS) {
    const options = document.createElement('optgroup');
    options.label = group.label;
    for (const voice of group.voices) options.append(new Option(voice.name, voice.id));
    select.append(options);
  }
  select.add(new Option(customLabel, CUSTOM_VOICE_ID));
}
