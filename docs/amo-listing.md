# AMO listing text

## Summary (250 characters max)

Stop nodding along. mnemo turns reading into active recall: after each section it blurs the text and asks what you remember, and it explains words in context. It saves nothing. Uses AI: free trial, then your own API key.

## Description

Reading something once rarely makes it stick. Recalling it does. mnemo adds recall to the articles and docs you read in Firefox.

- **Recall after each section:** two to four questions about what you just read, answered from memory while the section is blurred.
- **Explanations in context:** select a word or phrase to have it explained as it's used in the text.
- **Reading line:** a vertical line down the article's main headings that fills as you scroll, with each recall you've passed and its questions once you've opened it.
- **Vocabulary:** the words you looked up on the page, above its ten most central terms.
- **Nothing saved:** close the tab and mnemo forgets the page. Remembering is up to you.
- **Your choice of AI:** Claude, GPT, Gemini, anything on OpenRouter, or a free model running on your own computer.
- **Light and dark:** the cards and the panel match dark sites and Firefox's dark mode.

mnemo uses an AI model to write its questions. It has a limited free trial on Claude; after that you connect your own account with Anthropic, OpenAI, Google Gemini, OpenRouter or Runware, billed by that provider, or a free local model in Ollama or LM Studio. The text you read and the words you select are sent to that model to create questions and explanations. mnemo doesn't run in private windows. See the privacy policy.

## Categories

Choose up to two from the list AMO offers (education or productivity fit best, if listed).

## Platforms

Desktop only. mnemo uses the sidebar and has not been made for Android.

## Notes for reviewers

- Build: see README-build.md in the source package (`npm ci && npm run build`).
- Third-party libraries, from the public npm registry: react, react-dom (https://github.com/facebook/react) and
  @anthropic-ai/sdk (https://github.com/anthropics/anthropic-sdk-typescript).
- No remote code. Model responses are parsed as JSON data.
- To test: no account or key is needed; the free trial is on by default. Open a long article such as
  https://en.wikipedia.org/wiki/Consistent_hashing and scroll past a section.
- `<all_urls>`: mnemo has to read article pages on any site and call the model API the reader chooses: Anthropic,
  OpenAI, Google Gemini, OpenRouter, Runware, or a local server such as Ollama at an address the reader enters.
- The `innerHTML` warnings: the values mnemo assigns are constant SVG icons defined in the source; the others come
  from React.

## Support email

tufva@tufvalinde.com
