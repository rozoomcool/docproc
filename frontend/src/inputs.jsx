import React, { useLayoutEffect, useRef } from 'react';
import { Handle, Position } from '@xyflow/react';
import { ChevronDown, ChevronUp, GripVertical, Sparkles, X } from 'lucide-react';
import { moveInput, rules } from './model';
import { notify } from './live';

export const inputPort = (id) => 'input-' + id;

export function InputRow({ edge, index, editEdge, unlink, children }) {
  // A visual cue only, independent of graph selection and team presence.
  const trace = useRef([]);
  function clearTrace() {
    for (const el of trace.current) el?.removeAttribute('data-traced');
    trace.current = [];
  }
  useLayoutEffect(() => clearTrace, [edge.id, edge.source]);
  function highlight(ev) {
    const graph = ev.currentTarget.closest('.react-flow');
    trace.current = [
      graph.querySelector(`.react-flow__edge[data-id="${CSS.escape(edge.id)}"]`),
      graph.querySelector(`.react-flow__node[data-id="${CSS.escape(edge.source)}"]`),
    ];
    for (const el of trace.current) el?.setAttribute('data-traced', '');
  }
  return (
    <div
      className="inrow nodrag"
      data-label={edge.label}
      onClick={(ev) => ev.stopPropagation()}
      onPointerEnter={highlight}
      onPointerLeave={clearTrace}
    >
      <Handle
        type="target"
        id={inputPort(edge.id)}
        position={Position.Left}
        title={`Вход ${index + 1} · ${edge.label}`}
      />
      {children || <span className="index">{index + 1}</span>}
      <button
        className="clip grow"
        title={[edge.label, edge.detail, 'Настроить связь'].filter(Boolean).join(' · ')}
        onClick={() => editEdge(edge.id)}
      >
        {edge.label}
        {edge.detail && <span className="input-detail clip">{edge.detail}</span>}
      </button>
      {edge.rule !== 'direct' && <Sparkles size={13} title={rules[edge.rule]} />}
      <button title="Отключить" onClick={() => unlink(edge)}>
        <X />
      </button>
    </div>
  );
}

// Keep the gesture local. The ports and the document only move on drop.
// All rows have the same height, so one measurement also accounts for zoom.
export function InputList({ target, inputs, update, sectionLabel, ...actions }) {
  const drag = useRef(null);
  const count = inputs.length;
  function move(from, to) {
    if (from === to || !inputs[to]) return;
    const id = inputs[from].id,
      anchor = inputs[to].id;
    update((s) => moveInput(s, target, id, anchor, from < to), target === 'output');
  }
  function cancel() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    d.row.classList.remove('sorting');
    d.row.style.removeProperty('--shift');
    d.marker?.removeAttribute('data-drop');
    d.listeners.abort();
    if (d.grip.hasPointerCapture(d.pointer)) d.grip.releasePointerCapture(d.pointer);
  }
  function escape(ev) {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      cancel();
    }
  }
  useLayoutEffect(() => cancel, [inputs]);
  function start(ev, from) {
    if (ev.button !== 0 || drag.current || !ev.isPrimary) return;
    const grip = ev.currentTarget;
    const row = grip.closest('.inrow');
    const list = row.parentElement;
    const rect = list.getBoundingClientRect();
    grip.setPointerCapture(ev.pointerId);
    const listeners = new AbortController();
    drag.current = {
      listeners,
      from,
      grip,
      row,
      list,
      rect,
      pointer: ev.pointerId,
      y: ev.clientY,
      height: rect.height / count,
      scale: list.offsetHeight / rect.height,
    };
    window.addEventListener('keydown', escape, { capture: true, signal: listeners.signal });
    window.addEventListener('blur', cancel, { signal: listeners.signal });
  }
  function preview(ev) {
    const d = drag.current;
    if (!d || ev.pointerId !== d.pointer) return;
    const { left, right, top, bottom } = d.rect;
    const y = ev.clientY;
    if (Math.abs(y - d.y) < 3 && d.to == null) return;
    const outside = ev.clientX < left - 24 || ev.clientX > right + 24 || y < top - 24 || y > bottom + 24;
    const to = outside ? d.from : Math.max(0, Math.min(count - 1, Math.floor((y - top) / d.height)));
    d.row.classList.add('sorting');
    d.row.style.setProperty('--shift', (outside ? 0 : y - d.y) * d.scale + 'px');
    if (d.to === to) return;
    d.to = to;
    d.marker?.removeAttribute('data-drop');
    d.marker = to === d.from ? null : d.list.children[to];
    if (d.marker) d.marker.dataset.drop = to < d.from ? 'before' : 'after';
  }
  function drop(ev) {
    const d = drag.current;
    if (!d || ev.pointerId !== d.pointer) return;
    preview(ev);
    cancel();
    if (d.to != null) move(d.from, d.to);
  }
  return (
    <div
      className="input-list nodrag nopan"
      style={{ '--digits': String(count).length }}
      role="group"
      aria-label={
        sectionLabel
          ? 'Порядок блоков · ' + sectionLabel
          : target === 'output'
            ? 'Порядок блоков в документе'
            : 'Порядок входов преобразования'
      }
      onPointerMove={preview}
      onPointerUp={drop}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(ev) => {
        if (!ev.metaKey && !ev.ctrlKey) ev.stopPropagation();
      }}
    >
      {inputs.map((e, i) => (
        <InputRow key={e.id} edge={e} index={i} {...actions}>
          <input
            key={i}
            className="index order-number"
            type="number"
            inputMode="numeric"
            aria-label={'Позиция · ' + e.label}
            title={'Введите номер от 1 до ' + count + ' и нажмите Enter'}
            min={1}
            max={count}
            defaultValue={i + 1}
            onFocus={(ev) => ev.target.select()}
            onKeyDown={(ev) => {
              if (ev.key === 'Escape') ev.target.value = i + 1;
              if (ev.key === 'Escape' || ev.key === 'Enter') ev.target.blur();
            }}
            onBlur={(ev) => {
              const value = ev.target.valueAsNumber;
              ev.target.value = i + 1;
              if (Number.isInteger(value) && value >= 1 && value <= count) move(i, value - 1);
              else notify('Введите номер позиции от 1 до ' + count);
            }}
          />
          <button
            className="order-grip"
            title="Перетащить строку или переместить клавишами ↑ и ↓"
            aria-label={'Переместить · ' + e.label}
            disabled={count < 2}
            onPointerDown={(ev) => start(ev, i)}
            onKeyDown={(ev) => {
              const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: count - 1 }[ev.key];
              if (to == null) return;
              ev.preventDefault();
              move(i, to);
            }}
          >
            <GripVertical />
          </button>
          {count > 1 && (
            <div className="order-arrows">
              <button title="Переместить выше" disabled={!i} onClick={() => move(i, i - 1)}>
                <ChevronUp />
              </button>
              <button title="Переместить ниже" disabled={i === count - 1} onClick={() => move(i, i + 1)}>
                <ChevronDown />
              </button>
            </div>
          )}
        </InputRow>
      ))}
    </div>
  );
}
