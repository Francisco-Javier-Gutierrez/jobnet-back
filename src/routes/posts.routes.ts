import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import { getPosts, createPost, sharePost } from "../modules/social/presentation/posts.controller";
import {
  toggleLikePost,
  addCommentPost,
  deleteCommentPost,
  toggleBookmarkPost,
} from "../modules/social/presentation/post-interactions.controller";

const router = Router();

// Posts CRUD
router.get("/", adaptHandler(getPosts));
router.post("/", adaptHandler(createPost));

// Post Interactions
router.post("/:id/like", adaptHandler(toggleLikePost));
router.post("/:id/comment", adaptHandler(addCommentPost));
router.delete("/:id/comment/:commentId", adaptHandler(deleteCommentPost));
router.post("/:id/bookmark", adaptHandler(toggleBookmarkPost));
router.post("/:id/share", adaptHandler(sharePost));

export default router;
