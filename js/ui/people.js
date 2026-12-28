// How chats and people look in lists.
import { html, icon } from "./dom.js";

const SIGNS = { saved: "bookmark", bot: "robot", group: "group", channel: "channel" };
const WORDS = { saved: "Your own notes", user: "Private chat", bot: "Bot", group: "Group", channel: "Channel" };

export const wordFor = (type) => WORDS[type];

export const initialsOf = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => [...word][0]).join("").toUpperCase();

export const avatar = ({ title, type }) => html`<span class="avatar" aria-hidden="true">${type === "saved" ? icon("bookmark") : initialsOf(title)}</span>`;

/** A small sign for everything that isn't a chat with one person. */
export const signFor = (type) => SIGNS[type] && type !== "saved" && icon(SIGNS[type], WORDS[type]);
