# AMO listing text

## Summary (250 characters max)

Stop nodding along. mnemo turns reading into active recall: after each section it blurs the text and asks what you remember, quizzes you at the end, and explains words in context. Uses Claude AI: free trial, then your own API key.

## Description

Reading something once rarely makes it stick. Recalling it does. mnemo adds recall to the articles and docs you read in Firefox.

- **Recall after each section:** two to four questions about what you just read, answered from memory while the section is blurred.
- **Quizzes:** a multiple-choice quiz at the end of a chapter or page, plus one longer question that applies what you read.
- **Explanations in context:** select a word or phrase to have it explained as it's used in the text.
- **Memory:** save questions and words, and review them in the panel with your reading progress.
- **Optional Stick connection:** send what you save to your own Stick space (a separate project) for spaced repetition.

mnemo uses Claude, an AI model. It has a limited free trial; after that you need your own Anthropic or Runware API key, billed by that provider. The text you read, words you select and answers you write are sent to Claude to create questions and explanations. mnemo doesn't run in private windows. See the privacy policy.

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
- `<all_urls>`: mnemo has to read article pages on any site and call the model APIs.
- The `innerHTML` warnings: the values mnemo assigns are constant SVG icons defined in the source; the others come
  from React.

## Support email

tufva@tufvalinde.com
