# 0058 — The editor by touch

**Status:** done
**Priority:** requested by the repository owner on 2026-12-28
**Branch:** chore/0059-pdfjs-6
**Related:** [`features/0055`](0055-editor-layout.md) · [`features/0050`](0050-marquee-selection-and-multi-field-delete.md)

## Context

The editor has fitted a phone since `0055`, but moving and resizing a field listened to mouse
events only, so there a field stayed where it was first placed.

## Why the obvious approach is wrong

Replacing `mousedown` with `pointerdown` makes every field a place where the page cannot be
scrolled, and on a form full of fields that is the whole page.

## Goal

1. The first tap selects a field; a selected one is dragged. A swipe over any other scrolls.
2. By touch only the corners resize, with a larger target that grows away from the field.
3. The marquee and the text and image previews follow a finger too.
4. Nothing changes with a mouse.

## Out of scope

Selecting several fields one by one by touch: the marquee is the way.
