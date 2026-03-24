---
description: Notify the user when a task is complete or when significant progress is made
---

# Keep Me Posted Skill

Notify the user when a task is complete or when significant progress is made.

## Usage

Use this skill when the user asks to be kept updated, notified, or wants to be alerted upon completion:

**Trigger phrases:**
- "keep me posted"
- "let me know when you're done"
- "notify me when complete"
- "alert me when finished"
- "ping me when done"
- "give me a heads up"

## What to do

1. When user asks to be notified, acknowledge and confirm
2. When the task is complete, call `task_done_chime` with mode=beep
3. For long-running tasks, you can alert at milestones too

## Example

User: "run the build and keep me posted"

```
I'll run the build and notify you when it's done.
...
(build completes)
(Call task_done_chime with mode=beep)
"The build completed successfully! 🔔"
```

## Configuration

The alert settings are managed by the pi-alerts extension:
- `/alert mode` - Set default mode (beep, tone, speech, notification)
- `/alert beeps` - Number of beeps
- `/alert delay` - Delay between beeps
- `/alert volume` - Volume level

## Notes

- Always confirm you'll notify before starting a task
- For very long tasks, offer to alert at key milestones
- Use `task_done_chime` tool to trigger the notification
