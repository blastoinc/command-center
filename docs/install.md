# Install Command Center

The Blasto stack installer is designed to set up Command Center and the rest of the Blasto stack for you. You do not need technical knowledge, and you should not have to copy or paste keys.

> **Availability:** the stack installer has not been released yet. Until it is, ask the person who manages your systems to follow [Self-hosting](self-hosting.md).

## What you need

At most, the domain where you want to open Command Center, such as `example.com`.

## Database

The installer uses Hyperdrive with MySQL. You do not choose a database in Command Center.

## Which installer to use

| Installer | What it is for |
| --- | --- |
| **Stack installer** ([blastoinc/stack-installer](https://github.com/blastoinc/stack-installer)) | Handles the technical setup of the Blasto stack, including Command Center and its database. It is planned as a graphical app and a command-line tool. |
| **Blasto Node** ([blastoinc/node-desktop](https://github.com/blastoinc/node-desktop)) | Sets up a computer to provide compute or run the AI worker. You do not need it to set up the Command Center database. |

## Already using Command Center?

Your installation keeps its current database. You do not need to choose again.

## Technical details

Operators and installer developers can find the settings, commands and security requirements in [Self-hosting](self-hosting.md).
