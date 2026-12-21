package backfill

// BuildBatches splits threads and comments into ingest batches where every
// request contains at most 25 threads and at most 100 comments, preserving
// parent-before-child ordering. All batches carry recompute=false.
func BuildBatches(org string, threads []ThreadRecord, comments []CommentRecord) []BatchRequest {
	return buildBatchesWithLimits(org, threads, comments, MaxThreadsPerBatch, MaxCommentsPerBatch)
}

func buildBatchesWithLimits(org string, threads []ThreadRecord, comments []CommentRecord, maxThreads, maxComments int) []BatchRequest {
	if maxThreads <= 0 {
		maxThreads = MaxThreadsPerBatch
	}
	if maxComments <= 0 {
		maxComments = MaxCommentsPerBatch
	}
	if len(threads) == 0 && len(comments) == 0 {
		return nil
	}

	// Index comments by thread URI preserving input order.
	byThread := map[string][]CommentRecord{}
	for _, c := range comments {
		byThread[c.ThreadURI] = append(byThread[c.ThreadURI], c)
	}
	var batches []BatchRequest
	appendBatch := func(ts []ThreadRecord, cs []CommentRecord) {
		if len(ts) == 0 && len(cs) == 0 {
			return
		}
		batches = append(batches, BatchRequest{
			Org:       org,
			Mode:      "ingest",
			Recompute: false,
			Threads:   ts,
			Comments:  cs,
		})
	}

	for start := 0; start < len(threads); start += maxThreads {
		end := start + maxThreads
		if end > len(threads) {
			end = len(threads)
		}
		chunk := threads[start:end]
		var chunkComments []CommentRecord
		for _, t := range chunk {
			if cs, ok := byThread[t.URI]; ok {
				chunkComments = append(chunkComments, cs...)
				delete(byThread, t.URI)
			}
		}
		if len(chunkComments) == 0 {
			appendBatch(chunk, nil)
			continue
		}
		for cStart := 0; cStart < len(chunkComments); cStart += maxComments {
			cEnd := cStart + maxComments
			if cEnd > len(chunkComments) {
				cEnd = len(chunkComments)
			}
			cs := chunkComments[cStart:cEnd]
			if cStart == 0 {
				appendBatch(chunk, cs)
			} else {
				// Parent threads were inserted by the first batch; follow-up
				// comment batches stay within the comment limit.
				appendBatch(nil, cs)
			}
		}
	}

	// Comments referencing threads outside the provided slice still get
	// streamed in bounded comment-only batches (preserving input order).
	var leftover []CommentRecord
	for _, c := range comments {
		if _, still := byThread[c.ThreadURI]; still {
			leftover = append(leftover, c)
		}
	}
	for start := 0; start < len(leftover); start += maxComments {
		end := start + maxComments
		if end > len(leftover) {
			end = len(leftover)
		}
		appendBatch(nil, leftover[start:end])
	}
	return batches
}
