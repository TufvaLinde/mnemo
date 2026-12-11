# mnemo privacy policy

Last updated: 11 December 2026

mnemo is a Firefox extension that asks you questions about what you read.

## What stays in your browser

Only your settings, including any API key you paste in, are kept in the extension's local storage. Everything else
(article text, recall questions, central terms and words you looked up) is held in memory while the tab is open and is
forgotten when you close it or stop mnemo. mnemo does not run in private windows.

## What is sent, and when

mnemo starts by itself on pages that look like articles. You can turn that off, or switch it off for a site, in
Settings and the panel. While it is running on a page, it sends the following so that an AI model can write questions
and explanations:

- the text of sections you have read, their headings and the page title;
- the names of concepts already found on the same page;
- words you select for an explanation, with the text around them.

Page addresses are not sent, and nothing from other pages you have read is sent.

## Who receives it

- **With your own account:** your browser sends the requests straight to the provider you chose:
  [Anthropic](https://www.anthropic.com/legal/privacy), [OpenAI](https://openai.com/policies/privacy-policy/),
  [Google Gemini](https://ai.google.dev/gemini-api/terms), [OpenRouter](https://openrouter.ai/privacy) (which passes
  them on to the model's provider) or [Runware](https://runware.ai/privacy). If you choose a local server such as
  Ollama or LM Studio, the requests go to that server, usually on your own computer, and nowhere else.
- **On the free trial:** requests go to mnemo's service, which runs on
  [Cloudflare](https://www.cloudflare.com/privacypolicy/) and forwards them to Claude through Runware or Anthropic.

Those providers handle what they receive under their own policies.

## What the free trial service records

It does not store article text, titles or selections. It stores:

- a random ID created for your installation, with its total cost, number of requests and first and last use;
- a salted hash of your IP address with that day's total cost, to limit abuse. Rows older than three days are deleted
  when the service next records a request;
- the total cost per month across all users.

## Deleting your data

There is no reading data to delete: closing the tab forgets the page. Removing the extension deletes your settings.
Earlier versions of mnemo stored reading history and vocabulary; updating to this version deletes it. To have your
installation's trial counters deleted, contact the address below.

mnemo has no analytics or advertising, and the developer does not sell your data.

## Contact

tufva@tufvalinde.com
