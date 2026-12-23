# Install Command Center

The Blasto stack installer is designed to set up Command Center and the rest of the Blasto stack for you. You do not need technical knowledge, and you should not have to copy or paste keys.

> **Availability:** the stack installer has not been released yet. Until it is, ask the person who manages your systems to follow [Self-hosting](self-hosting.md).

## What you need

At most, the domain where you want to open Command Center, such as `example.com`.

## Choose a database

This is where Command Center keeps its records. There are two choices:

| Choice | When to use it |
| --- | --- |
| **Hyperdrive with MySQL (recommended)** | Best for most installations. It is more reliable than D1. |
| **D1** | Fine for many installations. There is no database server to manage. |

If you are not sure, keep the recommended choice. Changing it later may require your data to be moved, so ask for help before you switch.

## Which installer to use

| Installer | What it is for |
| --- | --- |
| **Stack installer** ([blastoinc/stack-installer](https://github.com/blastoinc/stack-installer)) | Handles the technical setup of the Blasto stack, including Command Center and its database. It is planned as a graphical app and a command-line tool. |
| **Blasto Node** ([blastoinc/node-desktop](https://github.com/blastoinc/node-desktop)) | Sets up a computer to provide compute or run the AI worker. You do not need it to choose the Command Center database. |

## Already using Command Center?

Your installation keeps its current database. You do not need to choose again.

## Technical details

Operators and installer developers can find the settings, commands and security requirements in [Self-hosting](self-hosting.md).
