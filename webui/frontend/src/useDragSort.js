import { useCallback, useState } from "react";

const DRAG_TYPE = "application/x-tela-sort-index";

export function moveItem(list, from, to) {
  if (!Array.isArray(list) || from === to) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}

export function useDragSort(onReorder) {
  const [dragIndex, setDragIndex] = useState(null);
  const [overIndex, setOverIndex] = useState(null);

  const reset = useCallback(() => {
    setDragIndex(null);
    setOverIndex(null);
  }, []);

  const handleProps = useCallback((index) => ({
    draggable: true,
    title: "拖动排序",
    onClick: (event) => event.stopPropagation(),
    onDragStart: (event) => {
      event.stopPropagation();
      setDragIndex(index);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(DRAG_TYPE, String(index));
      }
    },
    onDragEnd: (event) => {
      event.stopPropagation();
      reset();
    },
  }), [reset]);

  const dropProps = useCallback((index) => ({
    onDragOver: (event) => {
      if (dragIndex === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (overIndex !== index) setOverIndex(index);
    },
    onDragLeave: (event) => {
      if (event.currentTarget.contains(event.relatedTarget)) return;
      setOverIndex((current) => (current === index ? null : current));
    },
    onDrop: (event) => {
      if (dragIndex === null) return;
      event.preventDefault();
      event.stopPropagation();
      const from = dragIndex;
      reset();
      if (from !== index && typeof onReorder === "function") onReorder(from, index);
    },
  }), [dragIndex, onReorder, overIndex, reset]);

  return { dragIndex, overIndex, handleProps, dropProps };
}
