import { useMemo, useState } from "react";
import type { SessionState } from "./client";
import { SteerForm } from "./SteerForm";
import { flattenWorkers, type WorkerNode } from "./worker-xray";

const STATE_LABEL: Record<SessionState, string> = {
  running: "Running",
  "needs-you": "Needs you",
  failed: "Failed",
  idle: "Idle",
};

const money = (cost: number | undefined) => `$${(cost ?? 0).toFixed(2)}`;

function TreeItem({
  node,
  expanded,
  selectedId,
  onToggle,
  onSelect,
}: {
  node: WorkerNode;
  expanded: ReadonlySet<string>;
  selectedId: string | null;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const hasChildren = node.children.length > 0;
  const open = expanded.has(node.id);
  return (
    <li role="treeitem" aria-expanded={hasChildren ? open : undefined} aria-selected={selectedId === node.id}>
      <div className={`worker-row ${node.state}`}>
        {hasChildren ? (
          <button
            type="button"
            className="worker-toggle"
            aria-label={`${open ? "Collapse" : "Expand"} ${node.title}`}
            aria-expanded={open}
            onClick={() => onToggle(node.id)}
          >
            <span aria-hidden>{open ? "▾" : "▸"}</span>
          </button>
        ) : (
          <span className="worker-toggle-spacer" aria-hidden />
        )}
        <button type="button" className="worker-node" onClick={() => onSelect(node.id)}>
          <span className={`state ${node.state}`} aria-hidden />
          <span className="worker-node-title">{node.title}</span>
          <span className="worker-node-meta">
            {STATE_LABEL[node.state]} · {money(node.cost)}
            {node.files?.length ? ` · ${node.files.length} files` : ""}
          </span>
        </button>
      </div>
      {hasChildren && open && (
        <ul role="group">
          {node.children.map((child) => (
            <TreeItem
              key={child.id}
              node={child}
              expanded={expanded}
              selectedId={selectedId}
              onToggle={onToggle}
              onSelect={onSelect}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function WorkerXray({
  nodes,
  onOpen,
  onStop,
  onSteer,
}: {
  nodes: WorkerNode[];
  onOpen: (threadId: string) => void;
  onStop: (threadId: string) => void;
  onSteer?: (threadId: string, text: string) => Promise<void> | void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(flattenWorkers(nodes).filter((node) => node.children.length > 0).map((node) => node.id)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);
  const flat = useMemo(() => flattenWorkers(nodes), [nodes]);
  const selected = flat.find((node) => node.id === selectedId) ?? flat[0] ?? null;

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="worker-xray">
      <ul className="worker-tree" role="tree" aria-label="Workers">
        {nodes.map((node) => (
          <TreeItem
            key={node.id}
            node={node}
            expanded={expanded}
            selectedId={selected?.id ?? null}
            onToggle={toggle}
            onSelect={setSelectedId}
          />
        ))}
      </ul>
      <section className="worker-detail" aria-label="Worker details">
        {selected ? (
          <>
            <h3>{selected.title}</h3>
            <p className={`worker-state ${selected.state}`}>{STATE_LABEL[selected.state]}</p>
            <dl className="worker-facts">
              {selected.model && (
                <div>
                  <dt>Model</dt>
                  <dd>{selected.model}</dd>
                </div>
              )}
              <div>
                <dt>Cost</dt>
                <dd>{money(selected.cost)}</dd>
              </div>
              <div>
                <dt>Files</dt>
                <dd>{selected.files?.length ?? 0}</dd>
              </div>
              {selected.lastTool && (
                <div>
                  <dt>Last tool</dt>
                  <dd>{selected.lastTool}</dd>
                </div>
              )}
            </dl>
            {selected.files && selected.files.length > 0 && (
              <ul className="worker-files" aria-label="Files changed">
                {selected.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            )}
            {selected.threadId && (
              <div className="worker-actions">
                <button type="button" onClick={() => onOpen(selected.threadId!)}>
                  Open
                </button>
                <button type="button" onClick={() => onStop(selected.threadId!)}>
                  Stop
                </button>
              </div>
            )}
            {selected.threadId && (
              <div className="worker-steer">
                <h4>Steer at next checkpoint</h4>
                <SteerForm
                  key={selected.id}
                  placeholder="Guide this worker…"
                  submitLabel="Send guidance"
                  sentMessage="Guidance queued. The child has not read it yet."
                  disabled={!onSteer}
                  onSend={(text) => onSteer?.(selected.threadId!, text)}
                />
              </div>
            )}
          </>
        ) : (
          <p>No workers.</p>
        )}
      </section>
    </div>
  );
}
