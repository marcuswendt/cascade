# Loops

A loop runs the same nodes more than once. There are two reasons to want one, and each has a setting:

- **Pieces**: do the same thing to every part of a geometry, each part on its own.
- **Feedback**: do something again and again, each pass starting from the last one's result.

[`doc/examples/loops.cascade`](examples/loops.cascade) has one of each. Open it with `cascade doc/examples/loops.cascade`.

## Which one to use

| You want | Use |
| --- | --- |
| The same change to every piece, on the open canvas | Loop, Loop Piece and Loop End, set to Pieces |
| The same, tidied away in a box you can open | For Each |
| Passes that build on each other, on the open canvas | Loop, Loop Piece and Loop End, set to Feedback |
| Passes on images or any other value, or a history of every step | Feedback |

A For Each box and a Loop set to Pieces give the same result. Choose by whether you want to see the nodes.

## An open loop

1. Add **Loop** from the Create menu. Its Loop Piece and Loop End come with it, wired up.
2. Wire your geometry into Loop.
3. Put your nodes between Loop Piece and Loop End.
4. Carry on from Loop End.

Every node downstream of Loop, up to Loop End, belongs to the loop and is tinted on the canvas. Nodes after the loop take their wires from Loop End, never from inside: Studio refuses the wire and says why.

The wire from Loop to Loop End is what pairs them. Without it there is no loop.

Loop Piece also gives `index`, counting from 0, and the count. In Feedback mode these are the pass number and the number of passes.

## What counts as a piece

Set on Loop End, or on the For Each box:

- **Connected Parts**: everything joined together is one piece. Connected By decides whether touching at a point is enough, or only a shared edge.
- **Attribute Values**: everything with the same value of the named attribute is one piece.
- **Each Primitive**: every face or line is a piece. Loose points are left out.

Results are merged in piece order. Two pieces that shared a point each bring back their own copy; add a **Fuse** node to join them. An empty result drops the piece.

## Every piece looks the same

A random node inside a loop starts from the same seed for every piece, so Scatter puts its points in the same pattern each time. Wire Loop Piece's `index` (in a For Each box, Piece's) into the seed to vary them.

## Looking at one piece

Select a node inside a loop and the viewer shows a **Piece** control under the picture, or **Step** in Feedback. Type a number, drag it, or step through. It changes only what you look at, never the result.

A loop that holds project nodes, or nodes that cost money, write files or need the server, is not run again just to look.

## Heavy loops

Studio runs a loop over pieces in the background, so the page stays responsive, and it does not run a piece again when nothing about it changed. A loop that holds a project node, a Feedback, or a node that works with files, pictures or the GPU runs on the page. Select the loop and look at **Loop Runs** in Node Info to see where it ran and which node kept it there.

## Feedback passes

Loop End's `passes` sets how many times the loop runs. 0 gives the geometry back unchanged. Wire it from a node outside the loop, such as Time, to grow something over an animation.

Loop End keeps only the last result. To keep the steps on the way, for trails, use a **Feedback** box and set its History.
