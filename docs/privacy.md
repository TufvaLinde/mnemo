# mnemo privacy policy

Last updated: 4 December 2026

mnemo is a Firefox extension that asks you questions about what you read.

## What stays in your browser

Reading progress, recall questions, quiz results, your written answers, looked-up words and your settings (including
any API key or Stick link you paste in) are kept in the extension's local storage. Article text is held in memory while
the tab is open and is not saved. mnemo does not run in private windows.

## What is sent, and when

mnemo starts by itself on pages that look like articles. You can turn that off, or switch it off for a site, in
Settings and the panel. While it is running on a page, it sends the following so that Claude (an AI model) can write
questions and explanations:

- the text of sections you have read, their headings and the page title;
- words you select for an explanation, with the text around them;
- answers you write to longer questions;
- the names of concepts from your earlier reading, so the same idea isn't saved twice;
- questions you were already asked about the page, and terms you looked up on it.

Page addresses are not sent for this.

## Who receives it

- **With your own API key:** your browser sends the requests straight to the provider you chose,
  [Anthropic](https://www.anthropic.com/legal/privacy) or [Runware](https://runware.ai/privacy).
- **On the free trial:** requests go to mnemo's service, which runs on
  [Cloudflare](https://www.cloudflare.com/privacypolicy/) and forwards them to Claude through Runware or Anthropic.

Those providers handle what they receive under their own policies.

## What the free trial service records

It does not store article text, titles, selections or answers. It stores:

- a random ID created for your installation, with its total cost, number of requests and first and last use;
- a salted hash of your IP address with that day's total cost, to limit abuse. Rows older than three days are deleted
  when the service next records a request;
- the total cost per month across all users.

## Stick (optional, off unless you connect it)

If you paste a Stick link in Settings, mnemo sends your Stick space the page address and title, quiz questions and your
results, saved recall questions, longer questions and your score, and looked-up words with their explanations.
Disconnect it in Settings to stop.

## Deleting your data

**Settings → Erase everything mnemo remembers** deletes your reading data from the browser and keeps your settings.
Removing the extension deletes both. To have your installation's trial counters deleted, contact the address below.

mnemo has no analytics or advertising, and the developer does not sell your data.

## Contact

tufva@tufvalinde.com
