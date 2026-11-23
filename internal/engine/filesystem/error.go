package filesystem

import (
	"errors"

	"glass/internal/engine/stream"
)

var (
	ErrNotExist     = errors.New("no such file or directory")
	ErrNotDir       = errors.New("not a directory")
	ErrExists       = errors.New("file exists")
	ErrNotEmptyDir  = errors.New("directory not empty")
	ErrRootRemove   = errors.New("cannot remove root directory")
	ErrPermission   = errors.New("permission denied")
	ErrNotOwner     = errors.New("operation not permitted")
	ErrLinkDir      = errors.New("hard link not allowed for directory")
	ErrNotRegular   = errors.New("not a regular file")
	ErrSymlinkLoop  = errors.New("too many levels of symbolic links")
	ErrMoveIntoSelf = errors.New("cannot move a directory into itself")

	// These belong to open files, which live in stream; they are the same
	// values here so a caller can name either package.
	ErrIsDir          = stream.ErrIsDir
	ErrBadFD          = stream.ErrBadFD
	ErrNotImplemented = stream.ErrNotImplemented
	ErrBrokenPipe     = stream.ErrBrokenPipe
	ErrNoProcess      = stream.ErrNoProcess
	ErrIllegalSeek    = stream.ErrIllegalSeek
	ErrInvalid        = stream.ErrInvalid
)
