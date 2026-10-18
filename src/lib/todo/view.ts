import type { TodoView } from "@/components/todo-item";
import { dueLabel } from "./core";
import type { Todo } from "./queries";

/** 화면(클라이언트 컴포넌트)에 넘길 모양으로 바꾼다 */
export function toView(todo: Todo, today: string): TodoView {
  return {
    id: todo.id,
    title: todo.title,
    detail: todo.detail,
    status: todo.status,
    priority: todo.priority,
    dueDate: todo.dueDate,
    owner: todo.owner,
    noteId: todo.noteId,
    noteDate: todo.noteDate,
    due: todo.dueDate ? dueLabel(todo.dueDate, today) : null,
  };
}
